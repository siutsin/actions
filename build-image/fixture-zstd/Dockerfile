# The base image layers use zstd. Skopeo adds a zstd annotation when it writes
# the index for this archive, so publish-image must normalise the archive
# before it pushes by digest. The publish-proof job in test.yaml covers this.
FROM ghcr.io/home-assistant/home-assistant:2026.12.4@sha256:c3df3045f5b54ba0d889fe0f584284fb0c0feb249e2cfd93c1908e831d6cbfea
RUN true
