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

The previous production stays stopped and is no longer rebuilt, and the web part of version 1.19.0 is deployed on this
service only.

## What it keeps about people, and for how long

| Data | Where | How long |
| --- | --- | --- |
| The account: name, e-mail address, password (hashed by Keycloak), two-step verification, passkeys | PostgreSQL | Until the person deletes the account, then 30 days |
| The connected computers: their name, their system, the dates they signed in and were last opened | PostgreSQL | Until the night after the person signs them out, chooses a new password, or leaves the app unopened for 90 days |
| A team with a plan: its name, its plan, its seats and the end of the plan, each member and their role; for a team that pays through Stripe, its Stripe customer and subscription, the subscription's status and its next renewal. Not the licenses, signed again at each request | PostgreSQL | Until the night after 90 days past the end of its plan. A person leaves it when their account is erased; a team they own goes to its oldest member, an admin first, and a team with nobody else in it is erased with the account. The owner's erasure takes the team's Stripe identifiers with it and deletes the owner's customer at Stripe, which removes the card and stops the subscription |
| What an erased account leaves to delete at Stripe: the Stripe customer and subscription identifiers, nothing else | PostgreSQL (`stripe_erasures`) | Until Stripe has deleted the customer: tried again every hour. After a day of failures, each new one is an error in the service's log: delete the customer in the Stripe dashboard. The service counts a customer that Stripe says it does not have (404) as deleted |
| The Stripe events the service handled: their identifier, type and date, not their content | PostgreSQL | 30 days |
| The codes sent by e-mail, with the address: all there is of a sign-up that was not finished | PostgreSQL | 7 days; a code works for 15 minutes |
| Sign-ins and sign-in failures, with the e-mail address typed, and what the service did for each account. The person's IP address only for a sign-in with GitHub or Google, which goes through Keycloak's pages | Keycloak's events, in PostgreSQL | 30 days, or until the night after the account is deleted. A sign-in tried with an address that has no account: until the next night |
| The dates of sign-ins, data exports and deletion requests, without an IP address | PostgreSQL | No end date; once the account is erased, they carry a number that names nobody |
| The containers' logs: no e-mail address and no IP address | Docker, on the machine | The latest 30 MB of each container |
| The encrypted backups of all of the above | The machine | The 14 latest, one a day |
| | Each remote of step 7 | 35 days |

The `Cloud - Service check` workflow tries these lines on a real service: `ops/cloud/check-service.sh`. The privacy
policy (`frontend/lib/constants_en.ts`, `accountPrivacy`) says the same to the people, and names Oracle, Cloudflare,
Brevo and Stripe: change them together. The card, the billing address, the VAT number and the invoices of a team that
pays stay with Stripe (step 11): they never reach the service.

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
2. **Home region: Paris (`eu-paris-1`) or Marseille (`eu-marseille-1`).** The privacy policy says the service runs in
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
# Docker from Ubuntu's own packages, with its compose plugin; age and rclone for the backups.
sudo apt -y install docker.io docker-compose-v2 git age rclone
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

### HTTPS only

Behind the tunnel, the services see HTTP: Cloudflare sends visitors to HTTPS and tells their browser to stay there. In
the Cloudflare dashboard, on the domain: SSL/TLS, Edge Certificates.

| Setting | Value |
| --- | --- |
| Always Use HTTPS | On |
| HTTP Strict Transport Security (HSTS) | Enable HSTS, then: Max Age Header `12 months`, Apply HSTS policy to subdomains `Off`, Preload `Off`, No-Sniff Header `Off` |

Both apply to every name of the domain that goes through Cloudflare: turn them on once each of them answers in HTTPS.
A browser that has seen HSTS then refuses HTTP on that name for 12 months.

### The forwarded headers

Keycloak reads the visitor's address and the name asked for from the `X-Forwarded-*` headers (`KC_PROXY_HEADERS` in
`docker-compose.cloud.yml`). This rule leaves in them what Cloudflare sees. In the dashboard, on the domain: Rules,
Overview, Create rule, Request Header Transform Rule.

| Setting | Value |
| --- | --- |
| Rule name | `forwarded headers` |
| When incoming requests match | Custom filter expression: Field `Hostname`, operator `is in`, the three names. As an expression: `http.host in {"app.taskforce-project.fr" "api.taskforce-project.fr" "auth.taskforce-project.fr"}` |
| Modify request header | `Remove`, header name `X-Forwarded-Host`. Then Set new header: `Remove`, header name `X-Forwarded-For` |

Then Deploy. Cloudflare puts `X-Forwarded-For` back with the visitor's address alone
([its documentation](https://developers.cloudflare.com/rules/transform/request-header-modification/)), and Keycloak
takes the name from the request. The rule is one of the 10 of the free plan.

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

### No analytics

The privacy policy says that the account pages carry no analytics. Cloudflare's Web Analytics can add its script by itself
to the pages that go through the tunnel: in the dashboard, Web Analytics, leave `app.taskforce-project.fr` out. The pages
also refuse that script: it is not in their Content-Security-Policy (`frontend/next.config.ts`).

## 5. The settings and the secrets

```bash
cp .env.cloud.example .env.cloud
chmod 600 .env.cloud
nano .env.cloud
```

The file says what each line is. The secrets are drawn on the machine, for example `openssl rand -hex 32`, and stay in
`.env.cloud`, which git ignores:

- the version to run: the commit of the images (`TF_CLOUD_TAG`), that step 9 says how to choose;
- the two database passwords (the service's and Keycloak's), Keycloak's admin password, the secret of Keycloak's
  `taskforce-api` client;
- the encryption key of the data at rest (`openssl rand -base64 32`) and the secret of the sign-up challenge;
- the ID of the Cloudflare tunnel of step 4 (its secret is the credentials file, already on the server);
- the SMTP login of the e-mail sender (Brevo), for sign-up codes and password resets;
- Cloudflare Turnstile's keys. Optional, but do it before you open the sign-up to everyone: each sign-up sends an
  e-mail, and without Turnstile a patient robot can use up Brevo's daily quota, which also stops the password resets;
- optionally the GitHub and Google applications for "Sign in with GitHub or Google";
- the public key and the places of the backups (step 7);
- the key that signs the desktop app's team licenses (`TF_LICENSE_SIGNING_KEY`): `ops/cloud/license-key.sh` draws it
  and writes this line (step 10). Empty, the service gives no license and every app stays on the free plan.

**Keep a copy of `.env.cloud` in your password manager.** On a new machine, a backup only works with the same file:
the encryption key reads the encrypted columns, and Keycloak's client secret is also inside the backup.

### Who can open what

The backend, Keycloak and the backups do not share an administrator, so that a flaw in one does not open the others:

- PostgreSQL has one user per database (`taskforce` and `keycloak`), which cannot connect to the other database. Its
  administrator (`postgres`) has no password and only works from inside the container, for the daily job.
- The backend manages the accounts with its own account in the `taskforce-prod` realm (the role `manage-users`). It does
  not have Keycloak's administrator, and can change neither the realm nor its clients.

## 6. Start

The files are those of the images' commit from the first start, as at each update (step 9):

```bash
cd ~/taskforce
COMMIT="$(sed -n 's/^TF_CLOUD_TAG=//p' .env.cloud)"
git fetch --depth 1 origin "$COMMIT" && git checkout --detach "$COMMIT"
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

Sign-in with GitHub or Google needs one more step too: `bash ops/kc-setup.sh`, which says how to give it the
applications' secrets without typing them in the shell's history. It is safe to run again, and without the secrets it
keeps the ones Keycloak has. It sets the rule of a first sign-in, for the realm and every provider: a provider never
creates an account, and an identity from GitHub or Google joins an account of the same address only once the person
types that account's password, in the browser that signs in. Someone without an account is told to create one with
their email address. Someone
already linked signs in as before. `ops/check-first-login.sh` tries the rule on a throwaway Keycloak (CI: Keycloak -
First sign-in).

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

Keycloak reads `keycloak/realms/prod/taskforce-prod-realm.json` at its first start only. When an update changes that
file, its notes give the `kcadm.sh` command that makes the same change on the running realm. For the events, for
example:

```bash
docker compose -f docker-compose.cloud.yml --env-file .env.cloud exec keycloak \
  /opt/keycloak/bin/kcadm.sh update realms/taskforce-prod --config /tmp/kcadm.config \
  -s eventsExpiration=2592000 -s 'attributes.adminEventsExpiration=2592000' -s adminEventsDetailsEnabled=false \
  -s 'eventsListeners=[]'
```

### Accounts without a confirmed address

The service creates an account once its address is confirmed. An account that comes from another Keycloak, or that you
created by hand, may not be confirmed. If you bring accounts here, leave out the ones that say `"emailVerified": false`
in the export. To see the ones that are here:

```bash
docker compose -f docker-compose.cloud.yml --env-file .env.cloud exec postgres psql -U postgres -d keycloak_prod -c \
  "select u.id, u.username, to_timestamp(u.created_timestamp / 1000) as created
     from user_entity u join realm r on r.id = u.realm_id
    where r.name = 'taskforce-prod' and not u.email_verified and u.email is not null
    order by created"
```

Nothing erases them by itself: it can be an account you prepared for someone. The person who confirms the address with a
code gets a new account in its place. Show the list to the person in charge of the service first, then delete the ones
you did not create, one at a time, with the ID of the list:

```bash
docker compose -f docker-compose.cloud.yml --env-file .env.cloud exec keycloak \
  /opt/keycloak/bin/kcadm.sh delete users/<id> -r taskforce-prod --config /tmp/kcadm.config
```

### Accounts brought from another instance

Accounts brought here from another instance come without a password: leave out each account's `credentials` in the
export, for example with `jq 'del(.users[].credentials)'`. Each person chooses a password with "Forgot password?" on
the sign-in page, at their first sign-in here.

If the service's database is brought too, it comes without passkeys or tokens:

```bash
docker compose -f docker-compose.cloud.yml --env-file .env.cloud exec postgres psql -U postgres -d taskforce -c \
  "delete from user_credentials; delete from personal_access_tokens; delete from desktop_sessions"
```

### The website

The day the service opens, its legal pages must name it: `landing-page/src/pages/legal/privacy.astro` ("Where") and
`landing-page/src/pages/legal/notice.astro` ("Accounts and web app") still give the previous host. They change in a pull
request, with their dates.

## 7. Backups, outside the machine

Oracle can take the machine back, or close the account: a backup that only lives on it is not one. Each night, the daily
job (`ops/cloud/backup.sh`) makes Keycloak forget the events of the deleted accounts and the sign-ins tried with an
address that has no account, dumps both databases, encrypts the dump on the way, keeps the 14 latest on the machine,
sends the new one to each place you chose, and erases there the ones older than 35 days.

### The key

A dump holds every account. It is encrypted with [age](https://github.com/FiloSottile/age) for a **public** key, the only
one the server knows: whoever takes the server or the storage cannot open a dump. Create the pair on your own computer,
never on the server:

```bash
# Writes the private key in the file and prints the public one (age1...).
age-keygen -o taskforce-backup.key
```

- The public key goes in `.env.cloud`, `TF_BACKUP_PUBLIC_KEYS`.
- The private key (the whole file) goes in your password manager, and in a second place that does not depend on it, such
  as a printed copy. **Without it, no backup can be opened, by anyone.** Then delete the file.

### The place

Two things decide: outside Oracle, and in the European Union, as the privacy policy says. Nothing is created for you:
choose, then create it yourself. The policy names Cloudflare for these copies: to keep them elsewhere, change it first.

| Place | Why | What to choose |
| --- | --- | --- |
| **Cloudflare R2** (recommended) | Outside Oracle: it survives the loss of the Oracle account. 10 GB free; a dump is a few MB | Create bucket, Location, **Specify jurisdiction, `eu`**: it cannot be changed later |
| Oracle Object Storage (a second copy) | Outside the machine, not outside the account | A bucket in the machine's region, Paris or Marseille |

For R2, create in R2, Manage API tokens, a token with the permission **Object Read & Write** on **this bucket only**, then
write it in rclone's configuration, on the server (`nano ~/.config/rclone/rclone.conf`, then
`chmod 600 ~/.config/rclone/rclone.conf`):

```ini
[r2]
type = s3
provider = Cloudflare
access_key_id = <the token's access key ID>
secret_access_key = <the token's secret access key>
endpoint = https://<your Cloudflare account ID>.eu.r2.cloudflarestorage.com
acl = private
no_check_bucket = true
```

Then, in `.env.cloud`: `TF_BACKUP_REMOTES=r2:<the bucket's name>`. Several places are separated by spaces.

Sources: [R2, data location](https://developers.cloudflare.com/r2/reference/data-location/),
[R2 with rclone](https://developers.cloudflare.com/r2/examples/rclone/).

### The daily job

Run it once by hand: every line must be a success.

```bash
bash ops/cloud/backup.sh
```

Then install the daily timer (03:00 UTC):

```bash
sudo cp ops/cloud/tf-cloud-backup.service ops/cloud/tf-cloud-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now tf-cloud-backup.timer
```

### Put a dump back

It replaces everything: the accounts, the service's database and Keycloak's. Do it once before you open the service, when
there is nothing to lose: a backup that was never put back is a hope.

Download the dump on your own computer (from R2's page, or with `scp` from `~/backups` on the server), where the private
key is. The dump is decrypted there and goes to the server through SSH:

```bash
age -d -i taskforce-backup.key <dump>.sql.gz.age |
  ssh -i ~/.ssh/taskforce-cloud ubuntu@<public address of the machine> 'bash ~/taskforce/ops/cloud/restore.sh'
```

`restore.sh` checks that the dump is complete before it touches anything, stops the backend and Keycloak, puts both
databases back and starts them again. On a new machine, follow steps 2 to 6 first, with the same `.env.cloud`.

The accounts deleted since the dump are back with it: delete them again (the dump is at most a day old). If you close the
service for good, delete the buckets too: nothing else erases the last dumps.

## 8. Watch it

- **Memory, the first week**: Compute, Instances, `taskforce-cloud`, Metrics, Memory utilization. It must stay over
  20 %. If it does not, give the machine 3 GB instead of 4 (Edit, Shape).
- **Is it up**: the `Cloud - Ping` workflow asks the service's readiness every 30 minutes, from outside, and GitHub
  e-mails a failed run. It stays silent until you turn it on, once the service runs: in the repository's Settings,
  Secrets and variables, Actions, Variables, add `CLOUD_PING_URL` = `https://api.taskforce-project.fr/readyz`.
- **Is Keycloak's administration still closed**: the same workflow checks it when the variable `CLOUD_AUTH_URL` =
  `https://auth.taskforce-project.fr` is there: the administration console, the `master` realm and the account console
  must answer 404, the realm's sign-in must answer.

- **Is the daily job done**: `systemctl status tf-cloud-backup` on the server says `Deactivated successfully` and the
  time; `journalctl -u tf-cloud-backup` says what failed. The bucket's latest dump must be from last night.

## 9. Choose the version, update

The service runs the images of one commit, written in `.env.cloud` (`TF_CLOUD_TAG`), and the files of the same commit. It
never takes a newer version by itself. Each commit of `main` has its images: open the repository's Actions, `Cloud -
Images`, the latest successful run; its summary gives the line to write. Then, on the server:

```bash
cd ~/taskforce
COMMIT=<the commit of the run>
git fetch --depth 1 origin "$COMMIT" && git checkout --detach "$COMMIT"
sed -i "s/^TF_CLOUD_TAG=.*/TF_CLOUD_TAG=$COMMIT/" .env.cloud
docker compose -f docker-compose.cloud.yml --env-file .env.cloud pull
docker compose -f docker-compose.cloud.yml --env-file .env.cloud up -d
```

PostgreSQL, Keycloak and `cloudflared` also have an exact version, in `docker-compose.cloud.yml`: they change with the
repository, after its checks, never because their publisher released something.

## 10. Team licenses

The desktop app is free for a person on their own; a team pays. The service signs the license of each member of a
team with a key drawn here, which never leaves the machine. The desktop app only opens the licenses of the public keys
it carries, without network, for 30 days at most without being renewed online, then 14 days of grace with a notice.
The app renews it once a day while it runs online.

**The license key, once.** On the server, from the repository:

```bash
bash ops/cloud/license-key.sh
docker compose -f docker-compose.cloud.yml --env-file .env.cloud up -d backend
```

The script draws the key with `openssl`, writes it into `.env.cloud` (`TF_LICENSE_SIGNING_KEY`) without printing it,
and prints its public key. It refuses to replace a key that is already there. `docker-compose.cloud.yml` passes the
backend this variable only: the backend can also read the key from a file (`TF_LICENSE_SIGNING_KEY_FILE`), but here
the key is this line of `.env.cloud` and nothing else. Then:

- update the copy of `.env.cloud` in your password manager: on a new machine, only the same key signs licenses that
  the apps open;
- put the public key in `desktop/src/license.ts` (`PRODUCTION_LICENSE_KEYS`) and publish a desktop version. Until
  then, the apps open no license and stay on the free plan.

**Change keys.** Draw the next key into a file of its own, so that the current one goes on signing:

```bash
touch .env.cloud.next
ENV_FILE=.env.cloud.next bash ops/cloud/license-key.sh
```

Add the public key it prints to `PRODUCTION_LICENSE_KEYS`, after a comma, and publish a desktop version. Once the apps
have updated, put the `TF_LICENSE_SIGNING_KEY` line of `.env.cloud.next` in `.env.cloud`, in place of the old one,
restart the backend, update the copy in your password manager and delete `.env.cloud.next`. A later desktop version
removes the old public key.

**Give a team plan by hand**, before payments go online: a trial, or the plan offered to the pilot. A team has 2 seats
at least, as every team plan, and a team of 2 seats may have only its owner for a while. Each person needs a TaskForce
account, made in the desktop app or on `app.<domain>`. Then:

```bash
bash ops/cloud/grant-license.sh grant ada@example.com "Analytical Engines" TRIAL 2 30   # or GRANTED 3 90
bash ops/cloud/grant-license.sh add bob@example.com ada@example.com                     # within the seats
bash ops/cloud/grant-license.sh show
```

Each app gets the change within a day while it runs online, or at its next start. Settings, Account shows the plan;
two weeks before the end of a trial or of an offered plan, a notice at the top of the window says so, and the work
stays on the computer after it. A team is erased 90 days after the end of its plan. A person whose account is erased
leaves their team: a team they own goes to its oldest member, an admin first, and a team with nobody else in it is
erased with the account.

A team that pays through Stripe (step 11) is not changed by `grant-license.sh`: change its subscription in the Stripe
dashboard, or give it a plan by hand once the subscription has ended.

## 11. Stripe in test mode

A team pays per seat, the prices set in Stripe (for now 12 € excl. VAT per person and per month, or 120 € a year), for
2 seats at least. The 30-day trial
needs no card: it is a plan that TaskForce gives (step 10), not a Stripe trial. The owner pays from the desktop app, in
Settings, Account, Upgrade to Team: Stripe's payment page opens in the browser, Stripe tells the service through its
webhook, and the service writes the team's plan. The app waits for it after the payment, and every member's app gets it
with its license. The owner manages the subscription in Stripe's customer portal, from the same place. Until the live
launch, use **test mode only**: its keys start with `sk_test_`, and no card is charged.

**The settings** come from the environment, in a file that git ignores. Never put a key in the repository or in a message.

| Where | File | Read by |
| --- | --- | --- |
| Your computer, with `docker-compose.dev.yml` | `.env.dev` at the root, made from `.env.example` | the backend container, profile `dev` (`application-dev.yml`) |
| The server | `.env.cloud` (step 5) | the backend container, profiles `prod,cloud` (`application-prod.yml`) |

- `STRIPE_SECRET_KEY`: the secret key of test mode (Developers, API keys), `sk_test_...`;
- `STRIPE_WEBHOOK_SECRET`: the signing secret of the webhook, `whsec_...`: the one `stripe listen` prints on your
  computer, the endpoint's on the server;
- `STRIPE_PRICE_TEAM_MONTHLY` and `STRIPE_PRICE_TEAM_YEARLY`: the IDs of the two prices below, `price_...`;
- `STRIPE_AUTOMATIC_TAX`: `false` until the seller's VAT status is settled. `true` turns on Stripe Tax and asks for
  the customer's VAT number on the payment page; Stripe Tax must then be set up in the dashboard first;
- `STRIPE_PORTAL_CONFIGURATION`: optional, the ID of a portal configuration (`bpc_...`); empty, the default one.

Without the secret key or the prices, the app offers no payment; without the webhook secret, the service refuses the
webhooks. Until the app can add people to a team, leave these settings out of `.env.cloud`: a person alone would
otherwise pay for seats that nobody else can take. The backend reads the file when it starts. After a change, and the first time for this version's code, run
`.\scripts\docker.ps1 rebuild backend` on your computer; on the server,
`docker compose -f docker-compose.cloud.yml --env-file .env.cloud up -d backend`.

**In the Stripe dashboard, in test mode:**

1. Product catalog, a new product, the Team plan, with two recurring prices in euros, per unit (a unit is a seat) and
   excluding tax: 12.00 € every month and 120.00 € every year. Their IDs go into `STRIPE_PRICE_TEAM_MONTHLY` and
   `STRIPE_PRICE_TEAM_YEARLY`. Give both the same tax behavior, Exclusive: with `STRIPE_AUTOMATIC_TAX` on, the app
   then says "excl. VAT"; with it off, the app says nothing about VAT. The app shows the prices that Stripe gives:
   when it starts, the backend reads both and logs `Team prices read at Stripe`, or a warning that says what is wrong
   (an archived price, the two IDs swapped, a price that is not per seat, two currencies). Then the payment dialog
   shows no price, only that Stripe shows the amount before payment.
2. Settings, Billing, Customer portal: let customers update their payment method, see their invoices, switch between
   the two prices of the Team product, and cancel at the end of the billing period. Do not let them change the
   quantity: TaskForce checks the seats against the people in the team.
3. Billing, Revenue recovery, Retries: keep the retries within 2 weeks (Stripe's default is up to 8 retries in 2
   weeks), and when all retries fail, choose Cancel the subscription. After a failed payment, the team keeps its plan
   for 14 days from the start of the unpaid period, then loses it: longer retries would leave the team without its
   plan while Stripe still tries to charge it, and "leave the subscription past due" would go on billing a team that
   has lost its plan.
4. On the server only, Developers, Webhooks, a new endpoint: `https://api.<domain>/api/stripe/webhook`, with the
   events `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`, and the API version
   `2025-03-31.basil`, the one the service is written for. Its signing secret goes into `STRIPE_WEBHOOK_SECRET` of
   `.env.cloud`. The service reads each subscription again from Stripe, and finds an invoice's subscription where
   older and newer versions put it, but the event itself comes in the endpoint's version.

**On your computer**, the webhooks come through the Stripe CLI, which you sign in to your test account
(`stripe login`). On Windows the CLI is a single `stripe.exe`, often not on the PATH: call it by its full path, for
example `$env:LOCALAPPDATA\stripe-cli\stripe.exe` if you unzipped it there. In PowerShell, on one line:

```powershell
& "$env:LOCALAPPDATA\stripe-cli\stripe.exe" listen --forward-to localhost:8080/api/stripe/webhook --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed
```

In bash:

```bash
stripe listen --forward-to localhost:8080/api/stripe/webhook \
  --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed
```

It prints the signing secret of the session: put it in `STRIPE_WEBHOOK_SECRET` of `.env.dev`, restart the backend,
and leave `stripe listen` running during the test. The team plan reaches the app as a signed license, so the backend
needs a license key too. The script is in bash: on Windows, run it in Git Bash, from the root of the repository:
`ENV_FILE=.env.dev bash ops/cloud/license-key.sh` writes one into `.env.dev` and prints its public key. Start the
desktop app from the source (`desktop/README.md`, Develop) with these variables, in PowerShell:

```powershell
$env:TF_DESKTOP_LICENSE_KEYS = "<the public key that license-key.sh printed>"
$env:TF_DESKTOP_WEB_URL = "http://localhost:3000"
$env:TF_DESKTOP_API_URL = "http://localhost:8080"
$env:TF_DESKTOP_USER_DATA = "$env:TEMP\taskforce-stripe-test"
npm start
```

`TF_DESKTOP_USER_DATA` keeps the test apart from the installed app. In bash, the same variables go before `npm start`
on its line.

**The test, end to end:**

1. In the app, sign in, then Settings, Account, Upgrade to Team: Monthly, 2 seats, a team name, Continue to payment.
2. On Stripe's page, pay with the card `4242 4242 4242 4242`, any date in the future and any CVC. The browser says "Thank you",
   and `stripe listen` shows the events, each answered 200.
3. Within about ten seconds, the dialog says "Your team plan is active", and the card shows the Team plan and
   "Renews monthly on" its date. There is no notice at the top of the window.
4. Manage subscription opens the portal: the invoice is there. Switch to yearly, then cancel the subscription. Back in
   the app, the card says "Ends on" the end of the period instead of "Renews yearly on".
5. The notice at the top of the window comes two weeks before that end. To see it at once, set the subscription to
   end on a date less than two weeks away, from its page in the dashboard, then restart the app: the notice says when
   the team plan ends. A payment that fails brings the same notice, which then asks to update the card.

**Before the live launch**, two settings that test mode does not show. An owner who pays while a trial or an offered
plan still runs pays nothing until it ends: for the card networks, that is a free trial that turns into a payment, and
they ask for both.

- The reminder before the first payment. In the billing email settings
  (`dashboard.stripe.com/settings/billing/automatic`), turn on the email sent before a trial ends, with the link to a
  Stripe-hosted page, so that it says how to change the card or cancel. Stripe sends it 7 days before the end of the
  trial, or at once for a shorter one. It sends none in test mode: check the setting, not the inbox.
- The statement descriptor. In the account's public details (`dashboard.stripe.com/settings/business-details`), a
  shortened descriptor of 10 characters at most, for example `TASKFORCE`. A statement has 22 characters, and on the
  first payment after a trial Stripe writes `* TRIAL OVER` after the 10th: a longer descriptor loses its end. The
  service sets no descriptor of its own: Stripe uses the product's if it has one, the account's otherwise.

A plan given by hand lasts 366 days at most (`grant-license.sh`), so the end of a trial is always well within the two
years that Stripe allows.

## If Oracle is not an option

The same `docker-compose.cloud.yml` runs on any machine with Docker and 4 GB of memory. The cheapest paid one noted so
far: OVH's VPS-1, 2 vCores and 4 GB, 3.81 € excl. VAT a month (OVH's page, read on 19/10/2026).
