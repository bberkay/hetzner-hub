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
