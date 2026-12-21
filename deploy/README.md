# Personal hosting

The private production address is `https://aniwatch.jby-tech.online`.
Clients must connect to the same Tailscale network as this computer, then
sign in with the existing app administrator password. The domain needs an
`aniwatch` A record pointing to this host's Tailscale IPv4 address, plus an
`_acme-challenge.aniwatch` CNAME for the dedicated ACME DNS registration.
DNS and trusted HTTPS were activated and verified on 2026-12-21. The login
page responds successfully, and unauthenticated API requests return 401.

## Application server

Install `requirements.txt` into `.venv`, then run
`powershell -NoProfile -ExecutionPolicy Bypass -File deploy/install-startup.ps1`.
The shortcut starts `deploy/start.ps1` after Windows sign-in. To start it
immediately, run that script in a hidden PowerShell process. It runs Waitress
on **127.0.0.1:8094**, restarts after a server exit, and logs to the ignored
`instance/server.log`. The development server on port 8093 is separate.

`serve.py` enables Secure session cookies, so use the HTTPS domain rather
than HTTP port 8094 for sign-in. Sessions deliberately expire when the
application process restarts. Existing My List, history, and administrator
data remain in `instance/library.sqlite3`; back up that file privately.

## HTTPS and private access

Reuse the existing 9Drive Caddy listener on **127.0.0.1:10443**, reached via
the existing Tailscale TCP 443 forwarding. Add a separate hostname block
that proxies `aniwatch.jby-tech.online` to `http://127.0.0.1:8094`. Do not
replace 9Drive's hostname block or start another listener on the same port.
The shared proxy already starts after Windows sign-in.
Its startup shortcut uses a local wrapper that explicitly sets the existing
Caddy data/config directories, preserving certificates across restarts.

ACME DNS credentials and machine-specific Caddy configurations are kept in
ignored local storage. They must not be committed. Certificate validation
is delegated only for this hostname; it does not make the application public.
No router port forwarding or Tailscale Funnel is required.

Normal shutdown and restart remain available. The app is unavailable while
the computer is off and until Windows sign-in starts the application and
proxy. A full reboot must be checked manually after saving open work.
Streaming consumes this computer's internet connection, including its upload
bandwidth when watching from another network.

## Home-screen installation

Open the HTTPS address in Safari or Chrome while connected to Tailscale,
then use Add to Home Screen / Install. The login and application pages both
provide the Aniwatch manifest and purple play icon. Apple uses the 180px
touch icon; Android uses the 192/512px manifest icons with mask-safe artwork.
If an existing shortcut still shows its old image, remove that shortcut and
add it again from the refreshed site. This does not delete server-side My
List or history. Installation does not enable offline streaming.
