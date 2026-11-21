# Crossweb CLI Specification

## Summary

The Crossweb CLI is implemented as a single C-based entry point in `nob.c` and uses a two-stage build pattern. The first stage regenerates or re-executes the build helper, and the second stage performs the actual app or platform build steps. The current CLI already supports app initialization and platform-specific development flows for Windows and Android. Plugin scaffolding is the next major CLI feature and is still planned rather than fully implemented.

## Current Implementation Status

### What the CLI should do now

- `init <project-name>` to bootstrap the web frontend project
- `config` as a deprecated compatibility command; build flags are now supplied by the CLI
- `win dev` to start Vite and launch a Windows desktop build in development mode
- `win build` and `nob win build dev` to build a Windows desktop app in production mode or development mode.
- `android init` / `nob android dev` / `nob android build [dev]` / `nob android run` / `nob android install`
- Template copying, asset packaging, and Android build file generation

### What to do next

Reconfigure the CLI to support a more consistent command structure and add plugin scaffolding. The current commands are inconsistent and should be consolidated into a more uniform structure. The plugin scaffolding should allow developers to create new plugins, add platform support, and discover plugins from both local and package sources.

Consolidate the CLI commands and add plugin scaffolding:
- `init <project-name>` initializes a new Crossweb project in an existing directory.
- `dev` quickly builds and launches Vite in development mode for the current project.
- `build` builds the current project in production mode, generate bundles, and prepares it for deployment.
-  lete `nob android build` / `nob android build dev` default for Android release and `dev` for debug builds
- `android init` scaffolds a new Android project from the bundled template
- `android dev` to quickly build and launch the Android app in development mode
- `android build` to build the Android app in production mode.
- `android run` to launch the app on an emulator or device in production mode.
- `plugin` to list all discovered plugins, both local and from `node_modules`.
- `plugin init <name>` to scaffold a new plugin in the current project.
- `plugin add <name>` to add a plugin from `node_modules` to the current project.
- `plugin remove <name>` to remove a plugin from the current project.

## Application Commands

### `init <project-name>`
Initialize a Crossweb project in an existing directory. If a `project-name` is provided, it will create a new directory with that name and initialize the project inside it. This command sets up the necessary project structure, including configuration files and default templates.
The app name, title, and other metadata are derived from the `project-name` argument or prompted from the user if not provided.

Options:
- `-f, --force`: Force initialization even if the directory is not empty.
- `-d, --directory <path>`: Specify a custom directory for the project initialization.
- `-t, --template <template-name>`: Choose a specific template for the project initialization.
- `-A, --app-name <name>`: Set a custom application name for the project.
- `-W, --window-title <title>`: Set a custom window title for the application.

- `-h, --help`: Display help information for the `init` command.

### `dev`
Run your app in development mode with hot reloading for C code. It also runs Vite in development mode for the frontend.

Options:
- `-p, --port <number>`: Specify a custom port for the development server.
- `-o, --open`: Automatically open the default web browser to the development server URL.
- `-v, --verbose`: Enable verbose logging for debugging purposes.
- `--release`: Build the project in release mode instead of development mode.
- `--no-watch`: Disable file watching and live reloading.
- `--add-to-watch <file>`: Add a specific file to the watch list for live reloading.
- `--no-dev-server`: Skip starting the development server and only build the project.
- `-h, --help`: Display help information for the `dev` command.

### `build`
Build the current project in production mode, generating bundles and preparing it for deployment.

Options:
- `-o, --output <directory>`: Specify a custom output directory for the build artifacts.
- `-d, --debug`: Builds with the debug flag.
- `