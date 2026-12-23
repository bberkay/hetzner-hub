# Hub

One private page with a card for every app on the Hetzner server: a link to
the app and its saved login (password hidden until you press Show).

The whole hub is behind HTTP Basic Auth (`HTTP_BASIC_AUTH_*` in `.env.prod`).

## Apps

The cards come from `config/apps.json` (gitignored, see
`config/apps.example.json`). It is read on every page load, so after editing
it just redeploy; no rebuild is needed.

`icon` is optional: the name of an `.svg` or `.png` file in `public/icons`
(lowercase letters, digits and dashes). Icons are part of the image, so adding
one does need a rebuild.

## GitHub links and new changes

`repo` (`"owner/name"`) is optional too. It adds a GitHub link to the card and a
"3 new" badge that opens a popup with the commits pushed to the default branch since
you last opened it. With nothing new, the badge reads "Last changes" and opens
the 10 latest commits. The card also shows the date of the last commit. The top-level `repo` does the same for the hub
itself, at the bottom of the page.

The server reads the commits with `GITHUB_TOKEN` from `.env.prod`: a fine-grained
token with **Contents: Read-only** on those repos. It checks GitHub at most every
5 minutes. What you have seen is stored in each browser separately.

A badge means pushed to GitHub, not deployed to the server.

## Run locally

```bash
HUB_USERNAME=admin HUB_PASSWORD=admin npm start   # http://127.0.0.1:3300
./setup.sh                                        # same, in Docker (admin / admin)
```

## Deploy

```bash
./deploy.sh --host <ssh_host>          # sync + build + nginx + SSL
./deploy.sh --host <ssh_host> --full   # wipe the remote dir and rebuild from scratch
```

The app is installed to `/opt/hetzner-hub` and served at `https://<DOMAIN>`.
`./teardown.sh --env prod --full` on the server removes it again.
