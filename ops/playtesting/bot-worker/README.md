# Solving MTG worker

The worker claims official ruleset tournament series from Postgres, plays them with Playmat Rust, and uploads Zstandard replay pages to the existing archive bucket. Its Railway service has no public domain. Playmat serves tournament metadata and browser replay pages. The download route issues a short-lived bucket redirect so bulk reads can go directly to the bucket.

## Release

Deploy the root Playmat service and this worker from the same Git revision. Use the repository root as the build context and `ops/playtesting/bot-worker/Dockerfile` as the worker Dockerfile. Set the same `PLAYMAT_COMMIT` build argument for both builds. For a worker packaging-only release with the Rust and product sources unchanged, keep the worker’s `PLAYMAT_COMMIT` at its release SHA and use `PLAYMAT_BUILD_REVISION` to pin the deployed product’s engine revision. The product applies the queue tables in the shared `playmat_product` schema before the worker becomes ready.

Reference these variables from the existing production Playmat environment.

- `DATABASE_URL`
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`
- `PLAYMAT_S3_BUCKET`, `PLAYMAT_S3_ENDPOINT`, `PLAYMAT_S3_FORCE_PATH_STYLE`

Start with `PLAYMAT_BOT_WORKERS=2` and the `/healthz` check. Readiness checks the Rust executable, lists at most one object under the tournament prefix, and confirms a successful queue poll. It reports the engine revision and the number of active jobs. A draft has no claimable jobs even after all seats are enrolled. Opening a full draft starts its first round.

The front end reads ordered pages identified by SHA-256. Every Zstandard object decompresses to JSON with `events` for playback and `decisions` for analysis. Pages with engine-observed spell mana outcomes also have `spellManaPayments` records linked to traced prompts where available. Download paths in the manifest are stable and issue 300-second redirects. They can be requested again when needed. A page containing only analysis records can have zero visible frames. The authoritative replay uses the attempt that committed the game checkpoint.

Official capture renders one board and both hands. The archived browser payload still includes the same spectator board and both hands. Local capture keeps both full perspectives by default. The archived reproduction input selects the mode recorded for that game.

Each completed series logs elapsed time, replay page count and sizes and time spent uploading and registering pages. Page publication can overlap capture. Compare its duration with the total without adding the two figures.

## Development checks

- `cargo test --locked --release -p playmat-solving-engine` from the Rust workspace checks the existing evaluator and native replay capture.
- `node --test ops/playtesting/bot-worker/*.test.mjs` checks the queue adapter and independently decompressible pages. Set `PLAYMAT_SOLVING_ENGINE` to the release binary to run the native engine equivalence test. Set `PLAYMAT_TEST_DATABASE_URL` to an isolated PostgreSQL instance to also exercise a real lease interruption and resume.
