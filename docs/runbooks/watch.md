# Runbook: наблюдение, известия, копия в друг регион

Решенията са в ADR-0077. Веднъж на нов сървър, след `docs/runbooks/server.md`.

## 1. Известията (собственикът)
1. Профил в https://healthchecks.io (безплатен план) с пощата, на която да идват известията.
2. Пет проверки (Add Check) с имена и адреси (slug) точно: `server`, `program`, `copies`, `security`, `law`. За
   всяка Period **5 минути**, Grace **10 минути**.
3. Настройки на проекта → Ping key → създава се. Адресът е `https://hc-ping.com/<ключ>`. Който го има, може да
   праща фалшиви „всичко е наред“, затова не се пише в чат или в Git.
4. На сървъра: `nano /etc/kantora/watch.env`, ред `ALERT_URL=https://hc-ping.com/<ключ>`.
5. Проба: `systemctl stop kantora-watch.timer`. След около 15 минути трябва да дойдат писма. После
   `systemctl start kantora-watch.timer`.

Услугата пише само при промяна. Ежедневно напомняне, докато има проблем, се включва в профила ѝ.

## 2. Копията в друг регион (собственикът прави хранилището и ключа)
1. Scaleway → Object Storage → нов bucket: регион **Amsterdam (nl-ams)**, видимост Private, **Versioning включено**.
2. Lifecycle правила: за `log/` изтриване след 23 дни; за всичко: старите версии (noncurrent) се изтриват след
   7 дни.
3. IAM → ново приложение само за сървъра, с ключ. Bucket policy: `s3:ListBucket`, `s3:GetObject`,
   `s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload` само за този bucket. **Без**
   `s3:DeleteObjectVersion` и без право да променя самия bucket.
4. На сървъра: `bash /opt/kantora/releases/$(cat /etc/kantora/release)/offsite.sh`. Пита за пет реда; тайният
   ключ не се показва. Накрая прави първото копие.
5. Проба, че ключът не може да изтрие стара версия: прави се заедно, при стъпка 9.

## 3. Дойде известие
`journalctl -u kantora-watch.service -n 20` показва последния резултат; веднага: `systemctl start kantora-watch`.

| Проверка | Какво да се направи |
|---|---|
| нищо не идва (down без текст) | Сървърът или мрежата му: конзолата на Scaleway, рестарт. После `docker ps` |
| `server`: Не работи … | `docker logs` на програмата; връщане на предишната версия с нейния `release.sh` |
| `server`: Дискът е пълен | Стари версии: `docs/runbooks/server.md`. Преди триене се гледа кое е текущата и предишната |
| `server`: сертификатът | Логът на `proxy`. Порт 80 трябва да е отворен |
| `program`: Грешки | `journalctl CONTAINER_NAME=kantora-server-web-1 --since -1h`, ред с `"level":"error"`; мястото в кода: `scripts/where.mjs` |
| `copies` | `journalctl -u kantora-backup.service`; `pgbackrest info` в контейнера на базата. Докато промените не излизат, дискът се пълни |
| `security`: журналът не съвпада | **Нищо не се поправя.** Точка 4, после решение на собственика |
| `security`: опити, откази | В лога нарочно няма IP адреси; те са в таблица `auth.event` (`psql` в контейнера на базата). Ако е един адрес, спира се в защитната стена |
| `law` | `docs/runbooks/law-changes.md` |

## 4. Сверка на одитния журнал с другия регион
Свалят се файловете от `log/` за дните, които ни трябват (от друг компютър, не с ключа на сървъра), после на сървъра:

```bash
gunzip -c *.log.gz | bash /opt/kantora/releases/$(cat /etc/kantora/release)/audit-heads.sh
```

Изписва всеки ред, който липсва или е друг. Изтритите по реда си кантори не се броят за разлика.

## 5. Сървърът и копията на него ги няма
**Този ред още не е правен.** Връщането само от другия регион работи, когато сървърът е жив
(`REPO=2 deploy/restore.sh '<минута>'`, проверява го `pnpm test:server`). За нов, празен сървър трябват и тайните
при собственика (`docs/runbooks/keys.md`); редът се пише и репетира в стъпка 11.
