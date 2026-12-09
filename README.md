# Python Runner for Typora

Run Python code blocks in Typora with notebook-style controls and output below each block. This is community plugin by me, not an official Typora extension.

> [!IMPORTANT]
> This was tested with Typora 1.13.2 only on macOS 27 and requires the Typora community plugin system. Other platforms have not been verified yet but would love for some feedback or adaptations.
>
> Typora 2.0 is not out yet as of when I'm pushing this so a compatible version will be made later.

## Features

- Run a Python block with its play button or **Shift+Enter**.
- Shared blocks use the same Python session; switch a block to isolated mode to give it a separate session.
- Run shared blocks in order, reset the session, or restart and run all shared blocks.
- Continuous line numbers across shared blocks, and separate numbering for isolated blocks.
- Import a Jupyter `.ipynb` notebook into a new, empty Markdown note, including text outputs where supported.

## Requirements and installation

Install the plugin system first, following its own instructions. Then place `main.js`, `manifest.json`, and `input-bridge.py` together in a folder named `python-runner` inside its plugins directory. On the tested macOS setup that directory is:

```text
~/Library/Application Support/abnerworks.Typora/plugins/plugins/python-runner/
```

Restart Typora or open a new Typora window after installing. Create a fenced code block with the language `python` and use its play button.

## Python and input

The runner loads Pyodide and packages from a CDN, so it needs internet access. Python executes inside a web worker in Typora, not in your locally installed Python environment. Local Python packages and arbitrary filesystem access are not automatically available; package compatibility depends on Pyodide.

To use `input()`, start the included helper with local Python 3 in a terminal and leave it running:

```bash
python3 "$HOME/Library/Application Support/abnerworks.Typora/plugins/plugins/python-runner/input-bridge.py"
```

The helper listens on `127.0.0.1:49738`. Without it, blocks that call `input()` cannot accept input. On another operating system, use the path where you installed the helper.

## Importing notebooks

Open a new empty note, click **Import .ipynb**, paste the notebook's full path, and press Enter. Save the resulting note as a Markdown file. The original notebook is not changed. Notebook conversion is not a complete round trip: unsupported output formats may be omitted, and notebook metadata is not preserved.