#!/usr/bin/env sh
# PaperRead launcher for macOS / Linux. Installs packages on the first run, and again
# when an update changes pyproject.toml; other runs just start.
set -e
cd "$(dirname "$0")"
py=.venv/bin/python
stamp=.venv/paperread-installed.toml  # pyproject.toml as of the last successful install

install_packages() {
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python "$py" -e .
  else
    "$py" -m pip install -q -e .
  fi
}

if [ ! -x "$py" ]; then
  echo "Setting up PaperRead (first run only)..."
  if command -v uv >/dev/null 2>&1; then
    uv venv .venv --python 3.12
  else
    python3 -m venv .venv
  fi
  install_packages
  cp pyproject.toml "$stamp"
elif ! cmp -s pyproject.toml "$stamp"; then
  echo "Updating PaperRead packages..."
  if install_packages; then
    cp pyproject.toml "$stamp"
  elif "$py" -c "import easyread.server, pypdfium2, pdfplumber, PIL, pypdf" >/dev/null 2>&1; then
    echo "Could not update the packages (offline?). Starting with the installed ones; the next start tries again." >&2
  else
    echo "Setup failed. See the messages above." >&2
    exit 1
  fi
fi
exec "$py" -m easyread serve --open --exit-on-close
