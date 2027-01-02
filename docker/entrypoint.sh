#!/bin/sh
# Запуск платформы в контейнере и удержание процесса на переднем плане.
sh /opt/noa/noa-run.sh
touch /var/log/noa-web.log
exec tail -F /var/log/noa-web.log
