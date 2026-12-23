FROM node:24-bookworm-slim
WORKDIR /consumer

# Only install the pinned Clusterio runtime and the packed plugin.
COPY package.json source.json
RUN node --input-type=module <<'JS'
import {writeFile} from "node:fs/promises";
import pkg from "./source.json" with {type: "json"};
const dependencies = { [pkg.name]: "file:./chat_relay.tgz" };
for (const part of ["lib", "controller", "host", "ctl"]) {
    const name = "@clusterio/" + part;
    dependencies[name] = pkg.devDependencies[name];
}
await writeFile("package.json", JSON.stringify({ private: true, packageManager: pkg.packageManager, dependencies }));
JS
RUN corepack enable && corepack install && pnpm --version
COPY dist/chat_relay.tgz .
RUN --mount=type=cache,target=/pnpm/store \
    pnpm install --store-dir=/pnpm/store --prod --ignore-scripts --no-frozen-lockfile

# A sibling install prevents Node from finding the normal consumer's optional dependencies.
RUN --mount=type=cache,target=/pnpm/store \
    mkdir /text-only && cp package.json pnpm-lock.yaml chat_relay.tgz /text-only/ && \
    cd /text-only && pnpm install --store-dir=/pnpm/store --prod --ignore-scripts --frozen-lockfile --no-optional

RUN install -d -m 0700 -o node -g node /consumer/database
COPY ci/smoke.mjs ci/registry.mjs ci/startup.test.mjs ./
COPY ci/startup.test.mjs /text-only/

# Only the opt-in multiplayer test needs a display. The licensed client stays on a read-only mount.
ARG WITH_CLIENT=false
RUN if [ "$WITH_CLIENT" = true ]; then \
    apt-get update && apt-get install -y --no-install-recommends \
        xvfb xauth xdotool libgl1-mesa-dri libglx-mesa0 libopengl0 libxrandr2 libxi6 libxcursor1 libxinerama1 libasound2 \
        && rm -rf /var/lib/apt/lists/*; fi
CMD ["node", "smoke.mjs"]
