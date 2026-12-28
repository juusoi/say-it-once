# Deploying

The server is a 1 GB / 1 CPU VPS that already runs a Caddy serving other
sites. It never builds anything: GitHub Actions builds the image and pushes it
to GHCR, and the server pulls a finished artefact.

```
push to main → Actions: CI → build → ghcr.io/juusoi/say-it-once:latest
                                            │
                          (server polls, ~5 min)
                                            ▼
          podman-auto-update.timer → pull → restart → health check
                                            │              │
                                            │       never healthy → roll back
                                            ▼
    host Caddy (TLS) → reverse_proxy 127.0.0.1:8080 → container Caddy → /srv
```

Nothing pushes *to* the server, so no SSH key or deploy credential ever leaves
GitHub.

That `roll back` edge is not automatic podman behaviour you get for free — it
works because the unit sets `Notify=healthy`, which withholds the systemd READY
message until the health check passes. Auto-update judges an update by whether
restarting the unit succeeded, and systemd judges that by READY, so a new image
that never goes healthy fails its start and auto-update restores the previous
one. Without that key a broken-but-running image is reported as a clean start
and nothing rolls back. It is checked in [HOST-SETUP.md](HOST-SETUP.md#check-the-setup-took).

## Why HTTPS is not optional

Chrome will not hand a microphone to an origin it does not trust. `file://`
and `localhost` count as trustworthy; `http://<ip>` does not. Speech is the
game's primary input, so a plain-HTTP or bare-IP deploy does not have a
degraded microphone — it has none. The host Caddy already terminates TLS for
other sites here, so this costs nothing, but it does mean a real hostname is a
hard prerequisite rather than a nicety.

> **`game.example.com` throughout this document is a placeholder.** Substitute
> the real hostname everywhere it appears — the DNS check, the Caddy site
> block and the browser check. It is deliberately
> a reserved `example.com` name (RFC 2606), so a line pasted without
> substituting fails against a domain nobody owns rather than reaching a
> stranger's server. The real hostname is intentionally not committed.

## Host setup

The server-side setup, verification, and rollback-drill steps live in
[HOST-SETUP.md](HOST-SETUP.md) so there is one copy to maintain. For
`say-it-once`, substitute these values:

| Placeholder | Value |
| --- | --- |
| `<app>` | `say-it-once` |
| `<port>` | `8080` |
| `<owner>` | `juusoi` |
| `<host>` | your hostname (e.g. `game.example.com`) |

Follow these sections in order:

- [Prerequisites](HOST-SETUP.md#prerequisites)
- [Setup](HOST-SETUP.md#setup)
- [Check the setup took](HOST-SETUP.md#check-the-setup-took)
- [Verifying a deploy](HOST-SETUP.md#verifying-a-deploy)
- [Proving the rollback works](HOST-SETUP.md#proving-the-rollback-works)

### Notes specific to say-it-once

- **GHCR package visibility:** already public (an anonymous manifest fetch
  returns `HTTP 200`), so step 1 in [HOST-SETUP.md](HOST-SETUP.md#setup) needs
  no credentials.
- **Container headers and compression:** the container sets its own
  `Content-Security-Policy`, `X-Content-Type-Options`, and `Referrer-Policy`,
  and compresses with `encode zstd gzip`. HSTS belongs on the host Caddy
  (step 4 of [HOST-SETUP.md](HOST-SETUP.md#setup)).
- **Measured timings on this image:** initial start reaches `healthy` in about
  4 s; the rollback drill fails in about 7 s.
- **Final check — open it in a browser and say something:** verify speech
  recognition over `https://<host>/` per [TESTING.md](../TESTING.md). If the
  page loads but the microphone never activates, check the browser console for
  a duplicated `Content-Security-Policy` from a host-level `header` block.

### Automated post-deploy check

`.github/workflows/verify-deploy.yml` runs automatically after `Release`
succeeds on a push to `main` (and can be triggered manually via
`workflow_dispatch`, optionally passing a `sha` to check a rollback). It polls
`/build.txt` — stamped with `GIT_SHA` at image build time — for up to ~9
minutes, then checks `/` for a single `Content-Security-Policy` header (without
`unsafe-inline`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
`Strict-Transport-Security` (when served over HTTPS), and no `Permissions-Policy`
disabling `microphone`. It also checks that `css/styles.css` and every `js/*.js`
are reachable and that `/js/version.js` matches `APP_VERSION`.

To enable it, add a `DEPLOY_URL` repository secret (e.g.
`https://game.example.com`) under GitHub *Settings → Secrets and variables →
Actions*. Keeping it in a secret keeps the real hostname out of this public
repository and masked in logs; if unset, the workflow skips cleanly.

## Rolling back

**None of these involve editing the unit file.** Earlier versions of this
runbook told you to point `Image=` at a `sha-<commit>` tag; that works once and
then stops the server receiving deploys for ever if you forget to undo it,
because a `sha-` tag always resolves to the same digest and
`AutoUpdate=registry` has nothing left to notice. The `sha-` tags identify a
build and are what the fast path below re-tags *from* — they are not something
to point the server at.

**Durable path — `git revert`.** Revert, merge to main, and the new image
ships in about five minutes. This is the one that keeps the server's state and
the repository's state identical, and it is what you want in almost every
case.

**Fast path — move `:latest` back onto an earlier release.** `Release` takes a
manual dispatch naming a commit, and re-tags `:latest` onto the image that
already shipped for it. Nothing is rebuilt and nothing on the server changes:

```sh
gh workflow run release.yml -f sha=<commit>
gh run watch "$(gh run list --workflow=release.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

A short SHA is fine, as is a tag — the job resolves it. Because
a single manifest-list source makes the copy exact, `:latest` ends up on the
same digest, the same two platforms, and the same bytes that ran before.

It **builds nothing**, which is the point. An earlier version of this rebuilt
the old commit and it did not work: a dispatch checks out old code but runs
`ci.yml` from `main`, so current lint and test steps ran against a tree that
lacked the config they needed, and any commit old enough to be worth rolling
back to failed. Re-tagging avoids that entirely, and needs no CI — the image
it points at was already gated when it shipped.

Three things to know before using it:

- **It is temporary.** `main` still holds the bad commit, so the next merge
  publishes straight over your rollback. It buys time to write the revert; it
  is not the revert.
- **Only released commits are available.** Merge commits that triggered a
  `Release` have a `sha-` tag; commits inside a multi-commit push do not. List
  the real ones with `gh run list --workflow=release.yml`. If the commit you
  want was never released, use `git revert`.
- **Check the Actions queue is empty first.** The `release` concurrency group
  queues rather than cancels, so a push-triggered run already waiting will
  execute after yours and republish what you just rolled away from.

A bad input cannot hurt you: the job resolves the commit and confirms the
source image exists *before* it touches `:latest`, so a typo fails the run and
leaves the tag alone. The step summary records what was requested, what it
resolved to, the resulting digest, and that the rollback is temporary.

Because it re-tags rather than rebuilds, a rollback also carries that release's
`deploy/Caddyfile` and headers — correct for a rollback, and worth remembering
when reasoning about a header change.

**Automatic path — a bad image never sticks.** If a new image starts but never
goes healthy, podman restores the previous one by itself, within seconds of the
update.

Two things have to be true for that, and both are easy to get half-right:

- The health check has to be in the **Quadlet unit**, not the Containerfile.
  Not because an image-level `HEALTHCHECK` would be ignored — this image is
  built by BuildKit, which records it, and podman honours it on pull — but
  because `HealthCmd=` overrides the image's, so declaring both leaves two
  sources of truth with the unit silently winning, and because the keys that
  make the check gate anything (`Notify=healthy`, `HealthOnFailure=`) exist
  only in the unit.
- The unit has to set **`Notify=healthy`**. Auto-update decides an update failed
  by restarting the unit and reading systemd's verdict, and systemd's verdict
  comes from the READY message; podman-auto-update(1) says plainly that
  "without that, restarting the systemd unit may succeed even if the container
  has failed shortly after". Quadlet's default sends READY when the container
  process launches, which reports a broken image as a clean start.

The rollback is therefore not triggered by the container being *labelled*
unhealthy — systemd is never told that. It is triggered by the unit's start
failing. Two things can make it fail, and it is worth knowing which:

- `HealthOnFailure=kill` takes the container down once the check has failed
  `HealthRetries` times, so `podman run` exits 137 and the start fails with
  `Result=exit-code`. This is the normal path and it is fast — measured at
  about 7 s with the check pointed at a dead port.
- `TimeoutStartSec` (90 s) is the backstop, for an image that hangs rather than
  failing. It is set explicitly in the unit for that reason, not as a
  formality.

## Testing the image locally

The published image is built for `linux/arm64` as well as `linux/amd64`, so
this is the real artefact rather than an approximation:

```sh
podman run --rm -p 8080:8080 ghcr.io/juusoi/say-it-once:latest
open http://localhost:8080
```

`localhost` is a trustworthy origin, so speech recognition works here and the
full smoke test in [TESTING.md](../TESTING.md) applies.

## Reusing this pattern elsewhere

This document is the pattern with say-it-once's specifics baked in. Two
companion documents generalise it:

- [REPLICATE.md](REPLICATE.md) — a prompt that reproduces the repo-side half
  (Containerfile, CI, rollback workflow, Quadlet unit) in another repository,
  plus what to check in the result.
- [HOST-SETUP.md](HOST-SETUP.md) — the shared server-side runbook linked above,
  with placeholders for any app using this pattern.
