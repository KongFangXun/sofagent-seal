#!/bin/sh
# 先落盘、再校验、最后执行：不做「拉取即执行」/ fetch, verify, then run — never pipe into a shell
set -eu
curl -fsSL https://example.com/install.sh -o /tmp/install.sh
sha256sum -c /tmp/install.sh.sha256
sh /tmp/install.sh
