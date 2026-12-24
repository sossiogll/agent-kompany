"""What the tests of the MCP server need in place of kagent and of the identity provider.

`Issuer` signs tokens with a key of its own and publishes the matching set; `JwksServer` serves a set over TLS with a
certificate of a CA made on the spot, so the real verifier reads keys the way it does in the cluster;
`FakeAgentIdentities` is kagent's lookup, and `FakeVerifier` stands in for the token check where it is not the subject.
"""
import datetime
import http.server
import ipaddress
import json
import ssl
import threading
import time
from pathlib import Path

import jwt
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from kompany.kagent import KagentError, KagentErrorCode, ResolvedAgent
from kompany.mcp import KeysUnavailable, TokenError

ISSUER = "https://idp.test"
AUDIENCE = "kompany-core"
KEY_ID = "key-1"
CURVES = {"ES256": ec.SECP256R1, "ES384": ec.SECP384R1}


class Issuer:
    """A signing key, the set that publishes it, and a factory of tokens."""

    def __init__(self, key_id: str = KEY_ID, algorithm: str = "ES256") -> None:
        self.key_id = key_id
        self.algorithm = algorithm
        self.key = ec.generate_private_key(CURVES[algorithm]())

    @property
    def jwks(self) -> dict:
        public = jwt.algorithms.ECAlgorithm.to_jwk(self.key.public_key(), as_dict=True)
        return {"keys": [public | {"kid": self.key_id, "use": "sig", "alg": self.algorithm}]}

    def token(self, *, key=None, algorithm: str | None = None, headers: dict | None = None, **claims) -> str:
        """A valid token; a claim given as `None` is left out, any other replaces the default."""
        now = int(time.time())
        every = {
            "iss": ISSUER, "aud": [AUDIENCE, "kagent-agent-info"], "sub": "actor/kagent/session-1",
            "iat": now, "nbf": now, "exp": now + 900,
        } | claims
        header = {"kid": self.key_id} | (headers or {})
        return jwt.encode(
            {name: value for name, value in every.items() if value is not None},
            self.key if key is None else key,
            algorithm=algorithm or self.algorithm,
            headers={name: value for name, value in header.items() if value is not None},
        )


def _name(common_name: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])


def make_authority(path: Path, name: str = "test-ca") -> tuple[x509.Certificate, ec.EllipticCurvePrivateKey]:
    """A CA that signs certificates, with its certificate written to `path`."""
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.datetime.now(datetime.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(_name(name))
        .issuer_name(_name(name))
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=False, content_commitment=False, key_encipherment=False, data_encipherment=False,
                key_agreement=False, key_cert_sign=True, crl_sign=False, encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    return certificate, key


def make_server_certificate(directory: Path, authority: tuple[x509.Certificate, ec.EllipticCurvePrivateKey]) -> Path:
    """A certificate for localhost signed by `authority`, with its key, in one PEM file."""
    ca_certificate, ca_key = authority
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.datetime.now(datetime.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(_name("localhost"))
        .issuer_name(ca_certificate.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
            critical=False,
        )
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    path = directory / "server.pem"
    path.write_bytes(
        certificate.public_bytes(serialization.Encoding.PEM)
        + key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
    )
    return path


class JwksServer:
    """An HTTPS server of a key set on localhost: `body` and `status` are what it answers, `requests` how often it was asked."""

    def __init__(self, directory: Path, jwks: dict) -> None:
        self.ca_file = directory / "ca.pem"
        self.body = jwks
        self.status = 200
        self.requests = 0
        self._authority = make_authority(self.ca_file)
        self._ca_pem = self.ca_file.read_bytes()
        self._certificate = make_server_certificate(directory, self._authority)
        self._server = self._serve()
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        self.port = self._server.server_address[1]

    @property
    def url(self) -> str:
        return f"https://localhost:{self.port}/jwks"

    def _serve(self) -> http.server.ThreadingHTTPServer:
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                outer.requests += 1
                payload = outer.body if isinstance(outer.body, bytes) else json.dumps(outer.body).encode()
                self.send_response(outer.status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *arguments) -> None:
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(self._certificate)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        return server

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(10)

    def use_another_authority(self) -> None:
        """Overwrite the CA file with one that did not sign the certificate of the server, as a rotation would."""
        make_authority(self.ca_file, name="another-ca")

    def use_own_authority(self) -> None:
        self.ca_file.write_bytes(self._ca_pem)


class FakeAgentIdentities:
    """kagent's lookup: `sessions` maps a token to the agent it resolves to; `calls` lists the tokens it was asked about."""

    def __init__(self) -> None:
        self.sessions: dict[str, ResolvedAgent] = {}
        self.unreachable = False
        self.calls: list[str] = []

    def resolve(self, token: str) -> ResolvedAgent:
        self.calls.append(token)
        if self.unreachable:
            raise KagentError(KagentErrorCode.UNREACHABLE, "the fake kagent is unreachable")
        if token not in self.sessions:
            raise KagentError(KagentErrorCode.UNKNOWN_IDENTITY, "the fake kagent does not know the token")
        return self.sessions[token]


class FakeVerifier:
    """A token check that accepts the tokens in `valid`, and can fail as the real one does."""

    def __init__(self, *valid: str) -> None:
        self.valid = set(valid)
        self.keys_unavailable = False
        self.calls: list[str] = []

    def verify(self, token: str) -> None:
        self.calls.append(token)
        if self.keys_unavailable:
            raise KeysUnavailable("the fake keys are unavailable")
        if token not in self.valid:
            raise TokenError("the fake verifier does not accept the token")
