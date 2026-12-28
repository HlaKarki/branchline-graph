# Install

The built package is on npm:

```sh
npm install branchline-graph
```

Add `--global` to get the `branchline-graph` command. The rest of this page builds the package from this repository instead.

## Get the tools

You need:

- Blood 0.0.24. Its installer takes the latest version unless you name one.
- Clang 16 or later with a WebAssembly target. `clang --print-targets` must list `wasm32`. Apple clang 21 has it.
- `wasm-ld`, which is part of LLD
- Bun 1.4.5, or a later version. An older one may not read `loader/bun.lock`.
- Node 22.18 or later in version 22, or Node 23.6 or later

On macOS, with [Homebrew](https://brew.sh):

```sh
# Clang, if you do not have the Command Line Tools
xcode-select --install
# wasm-ld
brew install lld
# Node
brew install node
# Bun
brew install oven-sh/bun/bun
# Blood
curl -fsSLO https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh
sh install.sh --version 0.0.24
export PATH="$HOME/.blood/bin:$PATH"
```

If your Clang does not list `wasm32`, run `brew install llvm` and `export BLOOD_CC="$(brew --prefix llvm)/bin/clang"`.

On Ubuntu 24.04, which has [not been tried](development.md#what-is-not-tested):

```sh
# Clang and wasm-ld
sudo apt-get update
sudo apt-get install -y clang-18 lld-18 git curl unzip
export BLOOD_CC=/usr/bin/clang-18 BLOOD_WASM_LD=/usr/bin/wasm-ld-18
# Bun
curl -fsSL https://bun.com/install | bash
# Blood
curl -fsSLO https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh
sh install.sh --version 0.0.24
export PATH="$HOME/.blood/bin:$PATH"
```

For Node on Ubuntu, follow [the download page of Node](https://nodejs.org/en/download).

If Blood does not find your Clang or your `wasm-ld`, set `BLOOD_CC` and `BLOOD_WASM_LD` to their paths.

## Build and install the package

1. Clone this repository and go to its folder:

   ```sh
   git clone https://github.com/HlaKarki/branchline-graph.git
   cd branchline-graph
   ```

2. Build the WebAssembly file:

   ```sh
   scripts/build-wasm.sh
   ```

3. Build and pack the package:

   ```sh
   cd loader
   bun install
   npm pack
   ```

4. Install the packed file. For the `branchline-graph` command, install it globally:

   ```sh
   npm install --global ./branchline-graph-0.2.0.tgz
   ```

   To use it in your own program, run this in the folder of your project instead:

   ```sh
   npm install <path to branchline-graph>/loader/branchline-graph-0.2.0.tgz
   ```

The built package runs on Node `^20.16.0 || >=22.3.0` and has no dependencies.
