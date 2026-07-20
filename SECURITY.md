# Security policy

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability. Use the
repository's **Security → Report a vulnerability** flow to start a private
GitHub security advisory. Include the affected commit, reproduction steps,
impact, and any suggested mitigation.

You should receive an acknowledgement within seven days. A fix and disclosure
timeline will be coordinated in the private advisory.

## Supported versions

Security fixes target the current `main` branch. This project does not yet
publish versioned long-term-support releases.

## Operator responsibilities

- Generate unique `ADMIN_TOKEN` and database credentials.
- Keep `ADMIN_ALLOW_REMOTE=false` unless a trusted authentication boundary is
  added in front of the admin routes.
- Store Tripo and eBird keys outside Git and rotate them after suspected
  exposure.
- Keep the reverse proxy, Node.js images, PostgreSQL, and host OS patched.
- Back up both PostgreSQL and the `bird_assets` volume; test restores.
- Review rejected/quarantined assets only on a trusted machine.

The detailed threat model and hardening checklist are in
[docs/security.md](docs/security.md).
