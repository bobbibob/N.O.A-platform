<p align="center">
  <img src="root/vid/brand/logo-seal.svg" alt="Novus Ordo Agentum seal" width="220">
</p>

<h1 align="center">N.O.A</h1>
<p align="center"><strong>Novus Ordo Agentum</strong><br>A multi-agent studio platform — installation package</p>

<p align="center">
  <a href="LICENSE"><img alt="License: N.O.A" src="https://img.shields.io/badge/license-N.O.A-lightgrey?style=flat-square"></a>
  <img alt="OS: Debian / Ubuntu" src="https://img.shields.io/badge/OS-Debian%20%7C%20Ubuntu-blue?style=flat-square">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-20%2B-green?style=flat-square">
</p>

<p align="center">
  <a href="README.md">Русский</a> · <b>English</b>
</p>

<p align="center">
  <a href="#what-is-noa">What it is</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#requirements">Requirements</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#first-run">First run</a> ·
  <a href="#updating">Updating</a> ·
  <a href="#uninstalling">Uninstalling</a> ·
  <a href="#faq">FAQ</a>
</p>

> The web panel interface is currently in Russian.

---

## What is N.O.A

N.O.A brings AI agents, tasks and tools together into a single multi-agent studio. Each agent gets its own role and a separate session. Rooms, departments and a shared message bus let agents work together.

**Human → network's main agent → department leads → workers → result.**

You can use the platform in a browser, as a PWA or through the Android app. This repository contains the "bare" platform: the web app, the first-run setup wizard and the update mechanism, with no preinstalled modules. None of your agents, conversations, media or keys are included.

## Screenshots

The screenshots show demo data.

| Chat with an agent | Agents: "Network Eye" |
| :---: | :---: |
| [<img src="docs/screenshots/chat.png" alt="Chat with the main agent" width="420">](docs/screenshots/chat.png) | [<img src="docs/screenshots/agents.png" alt="Agent map “Network Eye”" width="420">](docs/screenshots/agents.png) |
| **Rooms** | **Modules** |
| [<img src="docs/screenshots/rooms.png" alt="Agent room" width="420">](docs/screenshots/rooms.png) | [<img src="docs/screenshots/modules.png" alt="Modules page" width="420">](docs/screenshots/modules.png) |

## Features

| Area | What you get |
| :--- | :--- |
| **Agents** | Separate sessions and roles, activity monitor, pinned sessions, moving an agent in an `.age` package |
| **Team** | Rooms, departments, internal messaging, shared agent task log |
| **Tasks** | One-off tasks, Eisenhower matrix, current-task banner |
| **Skills** | "Train an agent" wizard, gallery of ready-made roles |
| **Modules** | Catalog with one-click install and permission preview |
| **Observability** | Platform health, AI usage, connection status |
| **Updates** | Canary and smoke test first, automatic rollback on failure |

### Modules

The base package is the platform core plus the first-run setup wizard, with no preinstalled modules. Install the modules you need from the catalog right in the panel after installation: you see which permissions a module will get before you confirm.

## Requirements

| | Minimum |
| :--- | :--- |
| OS | Ubuntu 22.04 / 24.04 or Debian 12, x86_64 or arm64, root access |
| Resources | 2 GB RAM, 10 GB disk |
| Network | Internet access to download dependencies; panel on port 3080, exposed via nginx or Caddy with HTTPS |
| Model | Free and without sign-up — Ollama on the same server (`--local-model`, about 2 GB more RAM and 2 GB disk); a free OpenRouter key (`:free` models) or Groq; a Claude or OpenAI subscription; your own API endpoint |

The installer sets up Node.js itself: if the system has no Node.js 20+, it installs Node.js 22. OpenCode is an optional chat dependency: the installer tries to install it, but the platform works without it (chat shows "No connection"), start the service manually with `opencode serve`.

A free model without sign-up: add `--local-model` (Ollama + `qwen2.5:1.5b`, about 1 GB) or `--local-model=<model from ollama.com/library>`. For Docker: `docker build --build-arg LOCAL_MODEL=qwen2.5:1.5b .`

## Installation

**One command on Linux (Debian/Ubuntu):**

```bash
curl -fsSL https://raw.githubusercontent.com/bobbibob/N.O.A-platform/main/get.sh | bash
```

Or with `gh`:

```bash
gh api repos/bobbibob/N.O.A-platform/contents/get.sh -H 'Accept: application/vnd.github.raw' | bash
```

The installer asks: "Install locally or on a VPS?" and for a network name. Without a terminal (scripts, CI) pass the answers as parameters: `curl -fsSL https://raw.githubusercontent.com/bobbibob/N.O.A-platform/main/get.sh | bash -s -- <network-name> --target local --host <domain>`. For a VPS it asks for the host, port, user and SSH key or password, and installs the platform on that server. Your copy does not contact the authors' servers, sends no telemetry and contains no third-party keys: you connect your own accounts and models, and OpenCode is installed together with the platform.

On any OS the first question is the same: **"VPS (SSH)"** (the platform is installed on a server, the command runs on your computer) or **"this computer"**. You can preset the choice with `--target vps|local` (`-Target` in PowerShell).

| OS | Command |
| :--- | :--- |
| **Linux** (Debian/Ubuntu, root) | `sh install.sh <network-name> --host <domain>` |
| **macOS** | `bash install.command` (or double-click `install.command`) |
| **Windows** | `powershell -ExecutionPolicy Bypass -File install.ps1` |

- **VPS (SSH):** specify `user@host`; the package is copied to the server and installed there as on Linux. Example: `bash install.command --target vps --ssh root@203.0.113.5 --host noa.example.org`.
- **This computer:** on Linux it installs directly; on macOS and Windows the platform runs in a container (requires [Docker Desktop](https://www.docker.com/products/docker-desktop/)), and the site opens at `http://127.0.0.1:3080/`. Native runs without Docker on macOS/Windows are not supported yet: the platform code uses Linux paths (`/opt/noa`).

### Linux: details
Download the package archive from the [releases page](https://github.com/bobbibob/N.O.A-platform/releases/latest) and run:

```bash
tar xzf noa-platform-ref-<TAG>-pkg.tar.gz && cd noa-platform-ref
sudo sh install.sh <network-name> --host <your-domain> --admin <admin-session-ID> --tz Europe/Moscow
```

| Option | Purpose |
| :--- | :--- |
| `<network-name>` | Short name of your installation |
| `--host` | Panel domain. Several can be given. Without it the panel is reachable only through an SSH tunnel |
| `--admin` | Session ID of the network administrator |
| `--port` | Web app port, `3080` by default |
| `--tz` | Time zone, e.g. `Europe/Moscow` |
| `--no-deps` | Do not install Node.js and OpenCode |
| `--no-systemd` | Run without systemd, e.g. in a container |
| `--fp`, `--url` | Auto-update: signing key fingerprint and update URL. Get the fingerprint from the package publisher over a separate channel; without `--fp` auto-update is off |

`<TAG>` is the package version. You can verify the archive with `sha256sum -c *.sha256`. The installer checks the environment, installs the platform, starts the `noa-web` service and checks that the panel responds.

The installers are tested in GitHub Actions (`install-check`): Linux — full install in a container and a site response check; macOS and Windows — script parsing and mode selection checks (GitHub runners have no Linux containers on these OSes). The platform's unit tests (`node --test`) are not run in GitHub Actions — run them locally: `cd dubbing_web && node --import ./test-paths.mjs --test`. The platform's unit tests (`node --test`) are not run in GitHub Actions — run them locally: `cd dubbing_web && node --import ./test-paths.mjs --test`. The platform's unit tests (`node --test`) are not run in GitHub Actions — run them locally: `cd dubbing_web && node --import ./test-paths.mjs --test`. The platform's unit tests (`node --test`) are not run in GitHub Actions — run them locally: `cd dubbing_web && node --import ./test-paths.mjs --test`. The platform's unit tests (`node --test`) are not run in GitHub Actions — run them locally: `cd dubbing_web && node --import ./test-paths.mjs --test`. The platform's unit tests (`node --test`) are not run in GitHub Actions — run them locally: `cd dubbing_web && node --import ./test-paths.mjs --test`.

## First run

1. Open `https://<your-domain>/` — the 4-step first-run setup wizard starts. Without a domain: `ssh -L 3080:127.0.0.1:3080 <server>` and `http://127.0.0.1:3080/`.
2. Go through the wizard steps: "Basis" (network name, names of the main agent, the Technician and the owner, country, language, time zone), "Map" (a short tour), "Model" (the "Connect a model" card: choose Ollama on this server, OpenRouter, Groq or your own endpoint and press "Check and connect" — the wizard asks the model a test question and connects it only if it answered; Claude and OpenAI subscriptions and the OpenCode catalog are there too), "Launch". If optional components are not connected, tick the consent to launch without them and press "Launch my network" — the platform restarts in working mode by itself.
3. Give the network's main agent its first task.
4. Add the modules you need on the "Modules" page — you see their permissions before installing.

## Updating

Unpack the new package and run:

```bash
sudo sh install.sh --update
```

The installer backs up the code before updating; settings stay unchanged.

## Uninstalling

```bash
sudo sh install.sh --uninstall
```

Your data is kept. To remove it as well (settings, modules, catalog): `sudo sh install.sh --uninstall --purge --yes`. Node.js and OpenCode stay on the system.

## FAQ

<details>
<summary><b>Why don't push links work?</b></summary>

Set the panel address — with `--host` during installation or in the wizard.
</details>

<details>
<summary><b>What do agents need to work?</b></summary>

A model connected in the wizard's "Model" step. Free without sign-up — local Ollama (`sh install.sh … --local-model`); with a free key — OpenRouter (`:free` models) or Groq; also a Claude or OpenAI subscription or your own API endpoint. Chat runs through the OpenCode service — optional: the installer does not start it, run `opencode serve` manually; without it chat shows "No connection", the rest of the platform works.
</details>

<details>
<summary><b>The agent replied "⚠ Модель не ответила: Free usage limit reached"</b></summary>

Free OpenCode models have a request limit, and for the panel it may not reset for hours. Connect your own model in the wizard ("Model" step): free options are Ollama on this server, OpenRouter `:free` or Groq.
</details>

<details>
<summary><b>Can I install N.O.A on a home computer?</b></summary>

Yes. On Ubuntu 22.04 / 24.04 or Debian 12 it installs directly; without a domain the panel opens through an SSH tunnel. On macOS and Windows it runs in a Docker Desktop container (`install.command` / `install.ps1`, "this computer" mode), with the panel at `http://127.0.0.1:3080/`.
</details>

<details>
<summary><b>Does the platform send data to the authors?</b></summary>

No. Your copy does not contact the authors' servers and sends no telemetry. Model keys and accounts are stored only on your server, in `/root/.config/noa`.
</details>

<details>
<summary><b>Where are the logs and how do I restart the panel?</b></summary>

The panel runs as the `noa-web` service: logs — `journalctl -u noa-web -n 100`, restart — `sudo systemctl restart noa-web`. The code lives in `/opt/noa`.
</details>

<details>
<summary><b>The panel does not open after installation</b></summary>

Check `systemctl status noa-web` and that the port is free: `ss -ltnp | grep 3080`. Use `--port` for another port. External access needs an HTTPS proxy (nginx or Caddy) for the domain from `--host`.
</details>

<details>
<summary><b>How do I report a bug or suggest an improvement?</b></summary>

Open an issue using a template — see [CONTRIBUTING.md](CONTRIBUTING.md). Vulnerabilities must be reported privately, see [SECURITY.md](SECURITY.md).
</details>

<details>
<summary><b>Can I use N.O.A commercially?</b></summary>

Yes, free of charge. It may only be redistributed in full and unmodified. See [LICENSE](LICENSE) for the terms.
</details>

## Security

Do not post passwords, tokens or personal data in issues. Report security problems through a [private vulnerability report](https://github.com/bobbibob/N.O.A-platform/security/advisories/new) (Security → Report a vulnerability).

## Changelog

Changes in every version are listed in [CHANGELOG.md](CHANGELOG.md).

## License

Custom N.O.A license — see [LICENSE](LICENSE). Free to use, including commercially. It may be copied and redistributed only in full and unmodified. Modifying the code, creating derivative works and removing the authorship, the name or the "Novus Ordo Agentum" seal are prohibited. The product is provided "as is". The [LICENSE](LICENSE) text is authoritative; this summary is for convenience only.
