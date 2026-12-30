<div align="center">

<img src="media/icon.png" alt="Server Monitor icon" width="104" height="104">

# Server Monitor

**Your remote dev server in Orca's sidebar, over the SSH you already use.**

[Install](#install) · [What it shows](#what-it-shows) · [Add a server](#add-a-server) · [Access](#access-it-asks-for) · [Limits](#limits) · [Tiếng Việt](README.vi.md)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="media/screenshot-overview-light.png">
  <img src="media/screenshot-overview-dark.png" width="830" alt="The Server Monitor panel for a sample server: host load and memory, forwarded ports, Docker containers and top processes.">
</picture>

<sub>Drawn by Orca from the real panel. Every server, port and container in these pictures is made up.</sub>

</div>

You edit code here and run it on a remote machine. Server Monitor is a plugin for [Orca](https://github.com/stablyai/orca) that shows which of that server's ports reach this computer, and what is running there.

## Install

Needs Orca 1.4.300 or later.

```sh
orca plugin install ntnhan0605/orca-server-monitor
```

Orca shows the access the plugin asks for before it runs. Then open **Server Monitor** in the right sidebar and choose a server.

## What it shows

- **Ports.** Every listening TCP port on the server with its process or container, matched with the SSH forwards on this computer: forwarded, not forwarded, or forwarded with nothing behind it. Forwarded web ports link to `http://localhost:<port>`.
- **Docker containers.** Status, health and published ports. Unhealthy and restarting ones come first.
- **Processes.** The six using the most CPU and the six using the most RAM.
- **Host.** Load against the number of cores, RAM in use and available, swap, disks and uptime.
- **Status bar.** Click it to open the panel. It shows a summary such as `dev-server · 4 ports · RAM 43%`, also with the panel closed. It turns red when the server is offline, a forward is dead or a container has a problem.

![Problems in the panel: a dead forward, a restarting container and an unhealthy one.](media/screenshot-trouble.png)

The panel refreshes 10 seconds after the last read while you can see it. The status bar refreshes every minute and slows down to every 8 minutes while the server cannot be read. Both share one SSH connection at a time.

The text is in English or Vietnamese. It follows Orca's language; **Settings → Plugins → Server Monitor → Language** fixes it to one of them.

## Add a server

The list comes from `~/.ssh/config`; there is nothing else to fill in.

1. Add the server on the computer that runs Orca:

   ```
   Host dev-server
     HostName 192.0.2.10
     User dev
   ```

   Add `Port 2222` for another port, `IdentityFile ~/.ssh/my_key` for a separate key, or `ProxyJump jump-host` to go through another machine.

2. The plugin logs in with your SSH key only. If the server still asks for a password, copy the key to it (`ssh-keygen -t ed25519` makes one if you have none):

   ```sh
   ssh-copy-id dev-server
   ```

   Load a key with a passphrase first: `ssh-add`, or `ssh-add --apple-use-keychain ~/.ssh/my_key` on macOS.

3. Run `ssh dev-server` once in a terminal to confirm the server's host key. After that it must log in without asking anything.

4. Press refresh in the panel and choose the server.

Not in the list? Patterns with `*`, `?` or `!` and Git-only hosts (user `git`, GitHub, GitLab and similar) are left out, and names for the same server are merged into one.

### A VM behind a jump host

In the server list choose **Add a VM through a jump host…**, pick the jump host, and enter the VM as `user@host`, the way the jump host reaches it. **Test and save** connects once and saves the VM; if it cannot be reached you can still save it. Saved VMs are listed under their jump host and removed with the bin button. They are kept in the plugin's own settings, never in `~/.ssh/config`.

A server that already has `ProxyJump` in `~/.ssh/config` needs none of this. It shows "via" its jump host.

This computer logs in to both machines with its own SSH key, using OpenSSH's `ProxyJump`. Keys are not copied or forwarded, and host keys are always checked. When one is not trusted yet, the panel shows the command to run in a terminal to check it.

| The panel says | What to do |
| --- | --- |
| The SSH key was not accepted | Repeat step 2 |
| The host key is not trusted yet or has changed | Run `ssh` in a terminal. If the key has changed, ask the server's administrator before accepting it |
| The jump host could not be reached, or did not accept your key | The first hop failed: check the VPN, or that `ssh jump-host` works |
| The VM did not accept the SSH key | The second hop failed: add your public key to the VM, for example with `ssh-copy-id -o ProxyJump=jump-host user@vm` |
| Timed out, or no SSH connection | Check the network or your VPN |
| Docker did not answer | Docker is not running, or your SSH user may not use it |

## Access it asks for

| Access | Why |
| --- | --- |
| Runs its own code with your user account | To run `ssh` to the server you chose, and `lsof`, `ps` and `ssh -G` on this computer to find your forwards. A click on the status bar item runs Orca's own command line, `orca plugin open` (and `orca plugin list` for a development copy), to show the panel |
| Read and change the plugin's own settings | To remember the chosen server, the VMs you added and the language |

**Read-only.** On the server it runs one fixed script, [`src/probe.ts`](src/probe.ts), that only reads: nothing is installed or written, and no container, process or tunnel is started, stopped or changed. It sends back short process names, never command lines or environment variables, which can hold secrets.

**Only the chosen server.** The other hosts in the list are never contacted. For a VM that means its jump host and the VM.

**One small file.** ssh passes its options to the jump host's connection only through a config file, so the plugin keeps one in the temporary folder, readable by you alone. It turns off prompts and agent forwarding and then includes your `~/.ssh/config`. It holds no keys and is removed when the plugin stops. The plugin sends nothing anywhere else and has no analytics.

## Limits

- Built and tested on macOS, with Linux servers. The macOS server support has been tried only on a local Mac, not over SSH.
- Without root, a Linux server hides the process behind other users' ports. Those show the container that publishes them, else "unknown".
- A server without `docker` or `ss` shows its other sections and says what is missing.
- SOCKS (`-D`), remote (`-R`) and Unix-socket forwards are not listed. Only forwards held by `ssh` processes are found, not ones made by other apps.
- A VM must accept a key from this computer. A key that exists only on the jump host is not used.
- A jump host that asks for a password or a one-time code cannot be used.
- A forward to a VM is found in both forms, `ssh -J jump -L … vm` and `ssh -L port:vm-address:port jump`. The second reaches only ports the VM opens to its network.
- A forward added later through a control socket (`ssh -O forward`) shows "remote port unknown".

## Develop

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
```

`src/collect.ts` runs the commands, `src/parse-*.ts` read their output, `src/join.ts` matches forwards to ports, `src/monitor.ts` drives the status bar and `src/panel.tsx` draws the panel. Text lives in `src/en.ts` and `src/vi.ts`; a test keeps their keys the same. Tests use made-up output and never connect to a server.

## Licence

[MIT](LICENSE)
