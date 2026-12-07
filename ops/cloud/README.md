# The online service on Oracle Cloud, step by step

This is the procedure to run TaskForce's online service on Oracle Cloud's Always Free tier, for 0 € a month. It is
written to be followed by the person who owns the accounts, without help. Every account and every secret below is
yours: create them yourself, type them only on the server, and never paste them into an issue, a commit or a chat.

## What runs, and why it is small

The desktop app does all the work on the computer. The online service only keeps what has to be online: the accounts
and the sign-in of the app, and, in the following steps of this work, the licence, the Stripe payments and what a team
shares. It is the existing backend in a reduced profile (`cloud`), with Keycloak, PostgreSQL and only the account pages
of the web app. No web app, no AI, no file storage.

| Service | What it does | Memory |
| --- | --- | --- |
| `cloudflared` | The Cloudflare tunnel: no port is open on the server, Cloudflare holds the certificates | about 30 MB |
| `frontend` | The account pages: sign in, create an account, two-step verification, passkeys, the account page | about 60 MB |
| `backend` | The API in the `prod,cloud` profiles: every route outside the account answers 404 | 500 to 800 MB |
| `keycloak` | The accounts, the passwords, GitHub and Google | about 400 MB |
| `postgres` | The service's database and Keycloak's | about 100 MB |

About 1.3 GB of memory and less than 10 GB of disk in use. The addresses stay the ones the installed apps already
know: `app.taskforce-project.fr` (account pages), `api.taskforce-project.fr` and `auth.taskforce-project.fr`.

## Oracle's free tier, as read on 06/12/2026

- Ampere A1 (ARM): 1,500 OCPU hours and 9,000 GB hours a month, that is **2 OCPUs and 12 GB** in total, in one or two
  machines. Oracle halved it on 15/06/2026 without notice: it was 4 OCPUs and 24 GB.
- Two AMD machines of 1/8 OCPU and 1 GB each: too small for Keycloak and a Java service.
- 200 GB of disk in total (at least 47 GB per boot disk), 20 GB of object storage, 10 TB of outbound traffic a month.
- Everything in the home region chosen at sign-up, which cannot change.
- **An idle free machine can be taken back**: when, over 7 days, its CPU (95th percentile), its network and, for A1, its
  memory all stay under 20 %. This service is idle most of the time: its memory is what keeps it. This is why the
  machine below has 4 GB and not 12: about 1.3 GB in use is 33 % of 4 GB.

Sources: [Always Free Resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm),
[Free Tier](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm),
[InfoQ on the 15/06/2026 cut](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/).

## 1. Create the Oracle account

1. Sign up at oracle.com/cloud/free. Oracle asks for a phone number and a card to check who you are; it charges nothing
   unless you upgrade the account.
2. **Home region: Paris (`eu-paris-1`) or Marseille (`eu-marseille-1`).** The privacy policy says the data stays in
   France, and the free machines exist only in the home region, which never changes.
3. Upgrading to Pay As You Go keeps the free resources free and is what Oracle suggests when it has no ARM capacity
   left. It also means a mistake can cost money: if you upgrade, set a budget alert at 1 € (Billing, Budgets).

## 2. Create the machine

In the console: Compute, Instances, Create instance.

- Name: `taskforce-cloud`.
- Image: Canonical Ubuntu 24.04, the aarch64 build.
- Shape: Ampere, `VM.Standard.A1.Flex`, **2 OCPUs and 4 GB of memory** (the "Always Free-eligible" label shows).
- Boot volume: the default, about 50 GB.
- SSH key: on your computer, `ssh-keygen -t ed25519 -f ~/.ssh/taskforce-cloud`, then paste the content of
  `~/.ssh/taskforce-cloud.pub`.
- Network: the default virtual network with a public subnet, so that the machine can reach the internet.

"Out of host capacity" means Oracle has no free ARM machine left in that region for now: try again later (it can take
days), or upgrade to Pay As You Go (step 1.3).

Then, in the subnet's security list, keep only one inbound rule: SSH (port 22), from your own address if you can. The
service needs no other open port: Cloudflare's tunnel goes out from the machine.

## 3. Prepare the machine

```bash
ssh -i ~/.ssh/taskforce-cloud ubuntu@<public address of the machine>
sudo apt update && sudo apt -y upgrade
# Docker from Ubuntu's own packages, with its compose plugin.
sudo apt -y install docker.io docker-compose-v2 git rclone
sudo usermod -aG docker ubuntu && newgrp docker
# 2 GB of swap: room for Keycloak's start and for updates.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
sudo timedatectl set-timezone UTC
git clone --depth 1 https://github.com/taskforce-project/taskforce-fullstack.git ~/taskforce
cd ~/taskforce
```

## 4. The Cloudflare tunnel

The domain's DNS is at Cloudflare. In the Cloudflare dashboard: Zero Trust, Networks, Tunnels, Create a tunnel,
`cloudflared`, name `taskforce-cloud`. Copy the token it shows (it is a secret), then add three public hostnames:

| Public hostname | Service |
| --- | --- |
| `app.taskforce-project.fr` | `http://frontend:3000` |
| `api.taskforce-project.fr` | `http://backend:8080` |
| `auth.taskforce-project.fr` | `http://keycloak:8080` |

If the old tunnel of the school machines still holds these names, remove them from it first.

## 5. The settings and the secrets

```bash
cp .env.cloud.example .env.cloud
chmod 600 .env.cloud
nano .env.cloud
```

The file says what each line is. The secrets are drawn on the machine, for example `openssl rand -hex 32`, and stay in
`.env.cloud`, which git ignores:

- the database password, Keycloak's admin password, the secret of Keycloak's `taskforce-api` client;
- the encryption key of the data at rest (`openssl rand -base64 32`) and the secret of the sign-up challenge;
- the Cloudflare tunnel token of step 4;
- the SMTP login of the e-mail sender (Brevo), for sign-up codes and password resets;
- optionally Cloudflare Turnstile's keys, and the GitHub and Google applications for "Sign in with GitHub or Google".

## 6. Start

```bash
docker compose -f docker-compose.cloud.yml --env-file .env.cloud pull
docker compose -f docker-compose.cloud.yml --env-file .env.cloud up -d
docker compose -f docker-compose.cloud.yml --env-file .env.cloud ps
```

The images come from GitHub (`ghcr.io/taskforce-project/taskforce-fullstack/cloud-*`), built for ARM by the
`Cloud - Images` workflow. If `pull` is refused, the packages are private: make them public once, in the organization's
Packages, Package settings, Change visibility. Building them on the machine instead
(`docker compose -f docker-compose.cloud.yml --env-file .env.cloud build`) also works, slowly: stop the service first,
the build needs the memory.

Check, from your computer: `https://api.taskforce-project.fr/readyz` answers `ok`, and
`https://app.taskforce-project.fr/auth/login` shows the sign-in. Then open the desktop app, Settings, Account, Sign in.

Keycloak imports the `taskforce-prod` realm at its first start. Sign-in with a passkey needs one more step, once:
`keycloak/scripts/passkey-sessions.sh` (it says how to run it).

## 7. Backups, outside the machine

Oracle can take the machine back, or close the account: a backup that only lives on it is not one.

```bash
mkdir -p ~/backups
# rclone remotes, one per place that keeps a copy: Oracle's object storage (S3 compatible, with a Customer Secret
# Key) and a place outside Oracle (Cloudflare R2, or your own computer through SFTP).
rclone config
```

Then install the daily timer (03:00 UTC):

```bash
sudo cp ops/cloud/tf-cloud-backup.service ops/cloud/tf-cloud-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now tf-cloud-backup.timer
```

`ops/cloud/backup.sh` dumps the whole cluster (the service and Keycloak), keeps 14 dumps on the machine, and copies the
new one to each rclone remote named in `TF_BACKUP_REMOTES` (in `.env.cloud`). To restore a dump (it replaces the
whole cluster, accounts included):

```bash
PG_CONTAINER=taskforce-postgres-cloud PG_CLIENTS="taskforce-backend-cloud taskforce-keycloak-cloud" \
  bash ops/backup/pg_restore.sh ~/backups/<dump>.sql.gz
```

## 8. Watch it

- **Memory, the first week**: Compute, Instances, `taskforce-cloud`, Metrics, Memory utilization. It must stay over
  20 %. If it does not, give the machine 3 GB instead of 4 (Edit, Shape).
- **Is it up**: the `Cloud - Ping` workflow asks the service's readiness every 30 minutes, from outside, and GitHub
  e-mails a failed run. It stays silent until you turn it on, once the service runs: in the repository's Settings,
  Secrets and variables, Actions, Variables, add `CLOUD_PING_URL` = `https://api.taskforce-project.fr/readyz`.

## 9. Update

```bash
cd ~/taskforce && git pull
docker compose -f docker-compose.cloud.yml --env-file .env.cloud pull
docker compose -f docker-compose.cloud.yml --env-file .env.cloud up -d
```

## If Oracle is not an option

The same `docker-compose.cloud.yml` runs on any machine with Docker and 4 GB of memory. The cheapest paid one noted so
far: OVH's VPS-1, 2 vCores and 4 GB, 3.81 € excl. VAT a month (OVH's page, read on 19/10/2026).
