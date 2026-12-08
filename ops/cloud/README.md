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

The domain's DNS is at Cloudflare. **Create the tunnel from the command line, not in the dashboard.** Its rules are then
the ones of `ops/cloud/cloudflared.yml`, which the `Cloud - Tunnel rules` workflow checks:

| Name | What the internet reaches |
| --- | --- |
| `app.taskforce-project.fr` | the account pages (`frontend`) |
| `api.taskforce-project.fr` | the API (`backend`), which serves only the account's routes |
| `auth.taskforce-project.fr` | only the `taskforce-prod` realm, without its account console, and Keycloak's files: what a browser sees when it signs in with GitHub or Google |

Everything else answers 404, Keycloak's administration console and its `master` realm included. A tunnel created in the
dashboard (Zero Trust, Networks, Tunnels) would ignore that file and send all of `auth.` to Keycloak.

On your computer, install `cloudflared`
([Cloudflare's downloads](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/)),
then:

```bash
# Opens a page in your browser, where you pick the domain. It leaves ~/.cloudflared/cert.pem on your computer.
cloudflared tunnel login
# Prints the tunnel's ID and writes its credentials file, ~/.cloudflared/<ID>.json: a secret.
cloudflared tunnel create taskforce-cloud
# Points the three names to the tunnel.
cloudflared tunnel route dns taskforce-cloud app.taskforce-project.fr
cloudflared tunnel route dns taskforce-cloud api.taskforce-project.fr
cloudflared tunnel route dns taskforce-cloud auth.taskforce-project.fr
# Copies the credentials file to the server.
ssh -i ~/.ssh/taskforce-cloud ubuntu@<public address of the machine> 'mkdir -p ~/taskforce/.cloudflared'
scp -i ~/.ssh/taskforce-cloud ~/.cloudflared/<ID>.json \
  ubuntu@<public address of the machine>:taskforce/.cloudflared/credentials.json
```

If a name already points to another tunnel, such as the old one of the school machines, `route dns` refuses it: add
`--overwrite-dns` after `dns` when you are ready to move the name to this tunnel.

Then, on the server, make the credentials file readable by the `cloudflared` image's user only, and keep the ID for
step 5 (`CLOUDFLARE_TUNNEL_ID`):

```bash
cd ~/taskforce
sudo chown 65532:65532 .cloudflared/credentials.json && sudo chmod 400 .cloudflared/credentials.json
```

On your computer, delete `~/.cloudflared/<ID>.json` and `~/.cloudflared/cert.pem` once the tunnel runs (step 6): the
first runs the tunnel, the second creates and deletes tunnels and DNS records of the domain. `cloudflared tunnel login`
gives a new certificate when you need one.

### The rate limit on `auth.`

Keycloak's sign-in pages and its token endpoint are where passwords get tried. After 5 failures, Keycloak makes the
account wait, from 1 to 15 minutes; Cloudflare also limits each address. In the Cloudflare dashboard, on the domain:
Security, WAF, Rate limiting rules, Create rule.

| Setting | Value |
| --- | --- |
| Rule name | `auth sign-in` |
| If incoming requests match | Field `URI Path`, operator `starts with`, value `/realms/`. As an expression: `starts_with(http.request.uri.path, "/realms/")` |
| With the same characteristics | `IP` |
| When rate exceeds | `20` requests per `10 seconds` |
| Then take action | `Block`, for `10 seconds` |

The free plan allows one rule, counted by IP over 10 seconds, on the path only: the rule above uses it on `auth.`,
where the old servers' nginx limited the rate. A sign-in with GitHub or Google makes about 5 such requests; Keycloak's
files (`/resources/`) are not counted. The API limits its own sign-in routes itself.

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
- the ID of the Cloudflare tunnel of step 4 (its secret is the credentials file, already on the server);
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

Check also that Keycloak's administration is closed and its realm open:

```bash
# 404 for each of the three.
for path in /admin/master/console/ /realms/master/ /realms/taskforce-prod/account/; do
  curl -s -o /dev/null -w "%{http_code} $path\n" "https://auth.taskforce-project.fr$path"
done
# 200.
curl -s -o /dev/null -w "%{http_code}\n" https://auth.taskforce-project.fr/realms/taskforce-prod/.well-known/openid-configuration
```

Anything but 404 on the first three means the tunnel does not follow `ops/cloud/cloudflared.yml`: it was created in
the dashboard. Stop the service (`docker compose -f docker-compose.cloud.yml --env-file .env.cloud down`), delete that
tunnel and create it again as in step 4.

Keycloak imports the `taskforce-prod` realm at its first start. Sign-in with a passkey needs one more step, once:
`keycloak/scripts/passkey-sessions.sh` (it says how to run it).

### Keycloak's administration

Its console is not on the internet. Administer Keycloak with its command line, `kcadm.sh`, inside its container: the
administrator's name and password are already in the container's environment, nothing to type.

```bash
# Opens a session of the command line (it lasts until the container restarts).
docker compose -f docker-compose.cloud.yml --env-file .env.cloud exec keycloak bash -c \
  '/opt/keycloak/bin/kcadm.sh config credentials --config /tmp/kcadm.config --server http://localhost:8080 \
     --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"'
# Then any command, for example the realm's event settings.
docker compose -f docker-compose.cloud.yml --env-file .env.cloud exec keycloak \
  /opt/keycloak/bin/kcadm.sh get realms/taskforce-prod --config /tmp/kcadm.config \
  --fields eventsEnabled,eventsExpiration,adminEventsEnabled,adminEventsDetailsEnabled
```

The commands are in Keycloak's documentation: [Admin CLI](https://www.keycloak.org/docs/latest/server_admin/#admin-cli).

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
- **Is Keycloak's administration still closed**: the same workflow checks it when the variable `CLOUD_AUTH_URL` =
  `https://auth.taskforce-project.fr` is there: the administration console, the `master` realm and the account console
  must answer 404, the realm's sign-in must answer.

## 9. Update

```bash
cd ~/taskforce && git pull
docker compose -f docker-compose.cloud.yml --env-file .env.cloud pull
docker compose -f docker-compose.cloud.yml --env-file .env.cloud up -d
```

## If Oracle is not an option

The same `docker-compose.cloud.yml` runs on any machine with Docker and 4 GB of memory. The cheapest paid one noted so
far: OVH's VPS-1, 2 vCores and 4 GB, 3.81 € excl. VAT a month (OVH's page, read on 19/10/2026).
