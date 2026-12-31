# Runbook: сървърът

Устройство и причини: ADR-0073. Файловете са в `deploy/`.

## Проба на този компютър
`pnpm test:server` (около 5 минути, иска Docker и поне 10 GB свободно място). Прави отделен проект
`kantora-check` и го изтрива накрая. С `KEEP=1` остава пуснат: https://app.kantora.localhost:8443 и
https://panel.kantora.localhost:8443, писмата на http://localhost:8026.

## Нов сървър (репетирано в контейнер, на истински сървър още не)
1. Собственикът прави ключа за вход (`ssh-keygen`, файл `~/.ssh/kantora_trial`), профила при
   доставчика, въвежда картата и поръчва машината: Ubuntu 24.04, DEV1-L, диск 60 GB, публичен IPv4.
2. `ssh -i ~/.ssh/kantora_trial root@<адрес> 'cat > /root/setup.sh' < deploy/setup.sh`, после на
   сървъра `bash /root/setup.sh <име на сайта> <име на панела>`. Може да се пуска повторно.
3. Настройките без тайни са в `/etc/kantora/server.env`; прави ги същият скрипт.
4. `deploy/ship.sh root@<адрес>` от компютъра за разработка. Първото пускане прави и тайните.
5. Известията и копията в друг регион: `docs/runbooks/watch.md`.
6. **Копие на тайните при собственика** (`docs/runbooks/keys.md`). Прави се с `secrets-copy.sh save`.
   Без него копията не могат да се прочетат.

## Нова версия
`deploy/ship.sh root@<адрес>`, само след одобрение от собственика: сглобява последния commit, изпраща го
и пуска `release.sh` на сървъра. Докато тече миграцията, сайтът не
работи (на празна база около половин минута). При неуспех предишната версия се връща сама.

Старите версии остават в `/opt/kantora/releases` и като образи и заемат място. Махат се на ръка, без
текущата (`/etc/kantora/release`) и предишната.

## Писмата, докато няма истинска поща
`ssh -i ~/.ssh/kantora_trial -N -L 8025:127.0.0.1:8025 root@<адрес>`, после http://127.0.0.1:8025.

## Нощното копие
`systemctl list-timers kantora-backup.timer`; резултатът: `journalctl -u kantora-backup.service`.
Веднага: `systemctl start kantora-backup.service`. След `offsite.sh`
копието отива и в друг регион; дали става, следи проверката `copies` (`docs/runbooks/watch.md`).

## Наш профил за панела
Регистрация на публичния адрес, потвърден имейл, код от телефона, без кантора. После на сървъра:
`docker compose --profile tools run --rm tools scripts/panel-operator.mjs add <имейл>`
(с `--env-file` и `RELEASE` като в `release.sh`). Входът е на адреса на панела.

## Връщане към минута
`deploy/restore.sh '2027-01-15 10:42:00+02'` вдига копие **до** истинската база, без да я пипа. Кога и как
се превключва: `docs/runbooks/restore.md`.
