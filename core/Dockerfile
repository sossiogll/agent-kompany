FROM python:3.14-slim

RUN useradd --create-home --uid 1000 kompany
WORKDIR /app/core

COPY pyproject.toml ./
COPY src ./src
COPY openapi.json ./
# A regular install, not editable: the tests run on the files the package really ships, as in production.
RUN pip install --no-cache-dir ".[test]"

COPY tests ./tests
RUN chown -R kompany:kompany /app/core
USER kompany

CMD ["pytest"]
