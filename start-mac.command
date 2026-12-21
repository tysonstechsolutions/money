#!/bin/bash
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Install Node.js first: https://nodejs.org"; read -r; exit 1; }
node setup.js && { (sleep 1; open http://localhost:4321) & node server.js; } || read -r
