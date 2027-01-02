#!/bin/bash
# Retired (6 Oct 2026, the owner's rule): agents generate pictures ONLY for the person — with the tool generate_image
# (Claude: mcp__web__generate_image; OpenCode: web_agents.generate_image) in a turn started by the person's message.
# A direct local call to the chat generation API is refused by the server (403). the media agent's covers: tools/gen-cover.sh.
echo 'Отключено: агенты генерируют картинки только инструментом generate_image в ответ человеку. Обложки медиа-агента — tools/gen-cover.sh.' >&2
exit 2
