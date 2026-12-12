# Crossweb CLI

From the Crossweb directory on Windows, compile the driver with GCC. Project commands use Node.js and npm, and Android builds also require Gradle, a compatible JDK (verified with JDK 21), and the Android SDK/NDK.

```powershell
gcc -o nob.exe nob.c
.\nob.exe init my-app
cd my-app
.\nob.exe dev
```

Run `.\nob.exe build` to produce a portable Windows bundle in `build/bundle/`. Distribute the whole directory. It contains the native executable, WebView2 loader, and static Vite assets. The app uses the installed WebView2 runtime. Running the driver without arguments retains the legacy Windows build.

| Command | Behavior |
| --- | --- |
| `init [project-name]` | Scaffold a project and install its frontend dependencies. |
| `dev`, `win dev` | Build and launch the Windows app with Vite. |
| `build`, `win build [dev]` | Bundle the Windows app. With the legacy `dev` argument, compile the Vite-backed development app without launching it. |
| `config` | Edit project settings in the terminal and save them in `crossweb.json`. |
| `clean` | Remove generated Windows, frontend and Android build directories. Custom bundle directories stay at their specified locations. |
| `android` | Show Android subcommands. |
| `android init` | Scaffold from the Android template. Accepts `--package` and `--app-name`. |
| `android dev` | Start Vite and launch a debug APK on the emulator. |
| `android build [dev]` | Build a release APK or a Vite-backed debug APK. The supplied template uses the debug signing key for local installs. |
| `android run [dev]` | Build, install, and launch the selected APK. |
| `android install` | Install the existing release APK with adb. |
| `plugin` | List plugin commands, local plugins, and installed plugin packages. |
| `plugin init <name>` | Scaffold a native C plugin under `src/plugins/`. |
| `plugin add <name>` | Install an npm package in `web/` and copy its native plugin into the project. |
| `plugin update <name>` | Install the latest package version and replace its local native copy. |
| `plugin remove <name>` | Remove the local plugin and uninstall the package if managed by the CLI. |
| `help [command [subcommand]]` | Show usage. Commands also accept a trailing `-h` or `--help`. |
| `v`, `version`, `--version` | Print the CLI version. |

Android launch commands use an authorized device or start an installed emulator. Set `ANDROID_SERIAL` to select a device or `CROSSWEB_AVD` to select an emulator.

The generated plugin includes a publishable npm manifest named `crossweb-plugin-<id>`. Packages following this naming convention can ship their native entry point at the package root, including scoped packages. Alternatively, plugin packages declare `"crossweb": {"plugin": "native"}` in their npm manifest. Ship the native sources under `native/` with an entry point named `lib.c` or `src/plugin.c`. They compile from `src/plugins/<id>/` after installation. The local directory uses the package name with the scope and `crossweb-plugin-` prefix removed and hyphens converted to underscores.

## Incremental native builds

The first Windows GCC build compiles native objects into `build/cache/gcc/`. Later builds and plugin hot reloads reuse unchanged objects and report how many were compiled or reused. Changes to a C file or one of its included headers invalidate the affected objects. Different compiler options and toolchains have separate entries. WebView2 compiles separately from the application host, so editing the window or a plugin can reuse the WebView2 object.

Android keeps generated native files in place when their contents match, allowing the NDK build to reuse its objects for each ABI. Run `nob clean` for a cold build.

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
- `-c, --clean`: Clean the output directory before building.
- `-v, --verbose`: Enable verbose logging for debugging purposes.
- `--no-minify`: Disable minification of the build output.
- `--no-sourcemaps`: Disable generation of source maps for the build output.
- `-h, --help`: Display help information for the `build` command.

### `clean`
Clean the build artifacts for the current project, removing any generated files and directories.

### `config`
Launch a text-based user interface (TUI) for configuring the current project and its build settings

Options:
- `-h, --help`: Display help information for the `config` command.

The terminal prompts cover app name, window title, development port, hot reload, Android package name, and build environment variables. Press Enter to keep a value. After saving, choose an action to scaffold a frontend or Android project, manage plugins, or exit. Existing scripts using `config <feature>` can still generate the legacy build header.

### `help`
Display help information for the CLI and its commands. When used without arguments, it lists all available commands and their descriptions. When used with a specific command, it provides detailed information about that command, including its options and usage examples.

### `version` / `v`
Display the current version of the Crossweb CLI. This command is useful for verifying the installed version and checking for updates.

### `android`
Lists all available Android commands and options. It serves as a parent command for Android-specific operations, providing a structured way to manage Android builds and deployments.