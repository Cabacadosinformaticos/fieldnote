# Failed attempts (test tooling, not the system)

Runs of 9 December 2026 that failed because of the test scripts, kept for the record. Each was
fixed and the scenario rerun; the passing log is in the folder above.

- `fs7-*-fail-garage-on-edge`: the partition left the storage node on the `edge` network, where Garage
  still found its peers, so nothing was partitioned. The script now takes it off `edge` as well.
- `fs5-*`/`fs10-*` `-fail-admin-stdin`: in VM mode `docker exec` ran without `-i`, so the admin
  password never reached `create-admin`.
- `-fail-login2`, `-fail-totp-replay`: the load generator signed in with the TOTP code that had just
  confirmed its enrolment, which the API refuses since `last_totp_step` (migration 0010). It now
  waits for the next step.
- `-fail-mailpit`: no tunnel to Mailpit on node 1; `lib.sh` now opens one on 18026.
- `-fail-consent`, `-fail-consent2`: the load-test study had no consent text and could not start
  (`409 study_not_ready`); the load generator now sets one.
