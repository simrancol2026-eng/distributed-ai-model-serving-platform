# Nexus AI on Oracle Cloud Always Free

This deployment runs Spring Boot, PostgreSQL, and the four CPU inference
workers on one Ubuntu ARM64 VM. The Lovable frontend stays on its own HTTPS
URL and forwards API requests to this VM.

## VM

In the account's home region, use an Always Free Ampere A1 Flex VM with 2
OCPUs, 12 GB RAM, a public IPv4 address, and an Ubuntu 24.04 ARM64 image.
Check that the selected shape and storage are within the account's
remaining Always Free allocation. Configure SSH access to the machine and
install Docker Engine with the Compose plugin. Allow TCP 80 and 443 from
the internet for TLS and restrict SSH to the administrator's source IP.

## Start

In this directory on the VM, generate the PostgreSQL password locally and
set the public address in a private env file.

```sh
umask 077
printf 'NEXUS_DB_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env
read -r -p "VM public IPv4: " nexus_public_ip
printf 'NEXUS_PUBLIC_IP=%s\n' "$nexus_public_ip" >> .env
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

Create the env file once and retain it across upgrades. The initial startup
downloads four model checkpoints. Compose waits until all four workers
have loaded their models before starting Spring Boot. Caddy requests a
short-lived public IP certificate and renews it automatically. Check API
health over HTTPS using the VM's public IPv4. Workers, the application
port, and the database are reachable only on Docker's network.

After all four live inference capabilities work, set the Lovable server
relay upstream to that HTTPS origin and validate sign-in, saved tasks,
inference, and account separation before publishing. Healthcare is a
research demonstration. Use synthetic images in deployment checks.

## Data

PostgreSQL and model caches use named volumes across container restarts.
A fresh deployment starts with an empty account database. If existing
laptop accounts and tasks are needed, restore an authorized logical
PostgreSQL backup through a private transfer before opening the upgraded
site. Keep database backups outside the VM. Oracle may reclaim idle
Always Free instances, so the free tier does not provide an uptime
guarantee.
