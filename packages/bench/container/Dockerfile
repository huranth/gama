# DOCKERFILE ----

FROM node:24-slim AS builder
WORKDIR /work
RUN --mount=type=bind,source=.,target=/repo,rw \
    --mount=type=cache,target=/root/.npm \
    cd /repo \
    && npm ci --ignore-scripts \
    && npm run build:offline \
    && node packages/bench/container/install-runtime.mjs /opt/evaluator

FROM builder AS without-docs-install
RUN rm -rf \
    /opt/evaluator/install/node_modules/@huranth/gama-harness/README.md \
    /opt/evaluator/install/node_modules/@huranth/gama-harness/CHANGELOG.md \
    /opt/evaluator/install/node_modules/@huranth/gama-harness/docs \
    /opt/evaluator/install/node_modules/@huranth/gama-harness/examples

FROM node:24-slim AS evaluator
COPY --from=builder /opt/evaluator/root /repo
WORKDIR /repo/packages/bench
RUN chmod -R go-rwx \
      /repo/packages/bench/src \
      /repo/packages/bench/evals \
      /repo/packages/bench/container \
    && chmod go-rwx \
      /repo/vitest.base.ts \
      /repo/packages/bench/vitest.evals.config.ts \
    && mkdir -p /run/gama-eval-secrets \
    && chmod 0700 /run/gama-eval-secrets
ENTRYPOINT ["node", "--experimental-strip-types", "container/entrypoint.ts"]

FROM evaluator AS without_docs
COPY --from=without-docs-install /opt/evaluator/install/node_modules /repo/node_modules
ENV GAMA_EVAL_VARIANT=without_docs

FROM evaluator AS with_docs
COPY --from=builder /opt/evaluator/install/node_modules /repo/node_modules
ENV GAMA_EVAL_VARIANT=with_docs
