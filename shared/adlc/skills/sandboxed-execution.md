# Sandboxed execution

For backend and frontend applications, run tests, verification and third-party code in a fresh Docker-compatible container whenever possible. Docker, Podman, OrbStack and Kiri are examples. Third-party code includes dependency installs and their install scripts, downloaded tools and binaries, and external repositories.

Run mobile apps in an iOS Simulator or Android Emulator. Apply the container rule to their backend and web services.

1. Start a fresh container for the task, separate from the Paperclip server. Give it only the files and network access the task needs. Never grant privileged mode or access to the host container socket, production credentials or the Paperclip database. Use a non-root user, dropped capabilities and resource limits where supported.
2. Save evidence outside the container before cleanup. Record the candidate revision, image digest, commands, exit codes, logs, test reports and any screenshots supporting the result.
3. On success or failure, delete only the containers, volumes, networks and images this task created or built.

If a required container is unavailable or cannot be used, report the run as **unsandboxed**. Record why and exactly what ran outside the container.
