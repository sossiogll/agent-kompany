FROM golang:1.27.5@sha256:69a66737734b5ce5a8fd0d5f4a6f2cfa052d4c5771d9617947b0603680551deb AS base
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .

FROM base AS build
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /kompany-bridge .

# The race detector needs cgo, so the tests run in their own stage, which makes no binary. They
# run as root, as the sandbox's processes do: that is what proves the switch to an unprivileged user.
FROM base AS test
RUN unformatted="$(gofmt -l .)"; test -z "$unformatted" || { echo "not gofmt-formatted:"; echo "$unformatted"; exit 1; }
RUN go vet ./...
RUN go test -race ./...

FROM scratch AS final
COPY --from=build /kompany-bridge /kompany-bridge
