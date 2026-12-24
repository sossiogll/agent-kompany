# The images of the trial. `core` is the image the core's own tests run in, with the package installed as in production;
# `bridge` is what `docker build bridge` makes.
FROM python:3.14-alpine AS fakes
COPY fakes/model.py fakes/origin.py /fakes/

FROM python:3.14-alpine AS extension
COPY --from=bridge /kompany-bridge /kompany/bridge
COPY fakes/extension.py /probe/extension.py
# kagent runs a sandbox as the user of its image, and its root cannot become anybody else, so the bridge could not leave it.
USER 65534:65534

FROM core AS suite
COPY fakes/extension.py /suite/extension.py
COPY suite /suite
COPY github/manifest.json /suite/github.json
WORKDIR /suite
CMD ["pytest", "-p", "no:cacheprovider", "-v", "-rA", "--tb=short", "."]
