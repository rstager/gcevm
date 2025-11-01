#

This is a vscode extension that I am developing for my own use to make it easier to use google compute for my various projects.
I create a persistent bootable disk to host one or more projects, and I only spin up a VM when I want to work on it.
I use spot pricing to keep costs down. And I shut down the VM when Im not working on it.

If anyone is interested in using this extension, let me know at rkstager@gmail.com and I would be happy to put some time
into making it usable by others.

# GCE VM Manager

A Visual Studio Code extension for managing Google Compute Engine (GCE) virtual machines directly from your IDE.

## Features

- **VM List View**: View all your GCE VMs based on persistent disks across all zones
- **Real-time Status**: See VM status at a glance with color-coded indicators
- **VM Control**: Launch and stop VMs with a single click
- **Remote SSH Connection**: Connect to VMs directly via SSH with auto-start capability
- **Template Management**: Create and manage machine templates with GPU support
- **Max Run Duration**: Set time limits on running VMs to control costs
- **Credential Management**: Built-in service account credential setup with auto-generation

### Status Indicators
- Green circle: Running VM
- Gray circle: Stopped VM (no instance exists, only disk)
- Yellow spinner: VM is starting up
- Orange spinner: VM is shutting down

## Requirements

1. **Google Cloud Project**: You need an active GCP project with Compute Engine enabled
2. **gcloud CLI**: Required for SSH connections and credential auto-generation
3. **Remote-SSH Extension**: Required for SSH connections to VMs
4. **Permissions**: Your service account needs:
   - `compute.disks.list`
   - `compute.instances.get`
   - `compute.instances.list`
   - `compute.instances.start`
   - `compute.instances.create`
   - `compute.instances.delete`
   - `compute.instances.setMetadata`
   - `compute.machineTypes.list`
   - `compute.acceleratorTypes.list`

## Quick Start

### 1. Install Prerequisites

- Install [gcloud CLI](https://cloud.google.com/sdk/docs/install)
- Install [Remote-SSH extension](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-ssh)

### 2. Configure the Extension

1. Open the GCE VM Manager view from the Activity Bar
2. Click "Open Settings" or use the gear icon
3. Set your **Project ID**
4. Set up credentials (two options):
   - **Auto-Generate**: Authenticate with `gcloud auth login`, then click "Auto-Generate Credentials" (recommended)
   - **Upload Key File**: Upload an existing service account JSON key file

### 3. Start Managing VMs

- VMs will appear automatically based on persistent disks in your project
- Click the play button to launch a VM
- Click the stop button to delete the VM instance (disk remains)
- Click the Remote SSH icon to connect via SSH

## Usage

### VM Management

**Viewing VMs**
- VMs are listed based on persistent disks in your project
- Expand a VM to see details: machine type, CPU, memory, disk size, zone

**Launching a VM**
- Stopped VMs require a template to be assigned first
- Click the link icon to assign a template
- Click the play button to launch
- VMs are created as spot instances with auto-delete on preemption

**Stopping a VM**
- Click the stop button to delete the VM instance
- The persistent disk is retained
- Any assigned template remains for future launches

**Max Run Duration**
- Click the clock icon on a running VM
- Set a time limit (e.g., "2h", "30m", "1d2h30m")
- VM automatically shuts down after the specified duration
- Prevents runaway costs from forgotten VMs

### Template Management

1. Click the "Templates" view in the toolbar
2. Click the + icon to add a new template
3. Select machine type from the list (searchable)
4. Optionally add GPU configuration (type and count)
5. Optionally set default max run duration
6. Templates are auto-named based on their configuration

### SSH Connections

**From the VM List** (recommended)
1. Click the Remote SSH icon next to any VM
2. If stopped, the VM will automatically start
3. Extension waits for VM to be SSH-ready
4. Opens a new VS Code window connected to the VM

**From Remote-SSH Picker with Auto-Start**
1. Run command: `GCE: Set up Auto-Start for Remote SSH`
2. Follow the setup wizard
3. Use the green >< button → "Connect to Host..."
4. Select your VM from the list
5. VM automatically starts if stopped

### Settings Panel

Access via the gear icon in the VM view or command: `GCE: Open Settings`

- **Project Configuration**: Set project ID and default zone
- **Credentials**: Auto-generate or upload service account credentials
- **SSH Auto-Start**: Configure automatic VM startup for SSH connections
- **Disk Management**: Run full disk scan across all zones

## How It Works

1. **Disk Discovery**: Scans all GCP zones for persistent disks
2. **Instance Matching**: For each disk, checks if a VM instance exists
3. **Status Display**:
   - No instance: Stopped (gray)
   - Instance RUNNING: Running (green)
   - Instance PROVISIONING/STAGING: Starting (yellow spinner)
   - Transitioning: Starting/Stopping (animated spinner)

4. **VM Lifecycle**:
   - Launch: Creates a new spot instance from the existing disk using the assigned template
   - Stop: Deletes the instance completely (disk persists)
   - Connect: Launches if needed, then opens SSH connection

## Troubleshooting

### No VMs showing up

- Check that your Project ID is correct in settings
- Verify credentials are properly configured
- Click "Full Disk Scan" in settings to force a refresh
- Check that Compute Engine API is enabled in your GCP project

### Authentication errors

1. Try auto-generating credentials:
   - Run `gcloud auth login` in terminal
   - Click "Auto-Generate Credentials" in settings
2. Verify your service account has the required permissions
3. Check the Debug Console for detailed error messages

### SSH connection fails

1. Ensure Remote-SSH extension is installed
2. Verify `gcloud` CLI is in your PATH
3. Run `gcloud auth login` to authenticate
4. Test manually: `gcloud compute ssh <vm-name> --zone=<zone>`
5. Ensure VM has an external IP address

### VM doesn't start

- Check that a template is assigned to the VM
- Verify the template uses a valid machine type and GPU configuration
- Check GCP quotas for your project
- Review Debug Console for error details

## Known Limitations

- VMs are always created as spot instances with auto-delete on preemption
- Template assignments persist across sessions
- First SSH connection may take 1-2 minutes including startup time
- GPU availability varies by zone

## Release Notes

### 0.0.1

Initial release with:
- VM list view based on persistent disks
- VM launch and stop controls
- Template management with GPU support
- SSH connection with auto-start
- Built-in credential management
- Max run duration for cost control
- Multi-zone disk scanning

## License

MIT
