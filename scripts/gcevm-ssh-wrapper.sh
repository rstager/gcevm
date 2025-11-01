#!/bin/bash
# GCE VM SSH Wrapper
# This script ensures a GCE VM is running before attempting SSH connection
# Usage: gcevm-ssh-wrapper.sh <full-hostname>
# Where hostname format is: <vm-name>.<zone>.<project-id>

FULL_HOST="$1"

if [ -z "$FULL_HOST" ]; then
    echo "Usage: $0 <vm-name>.<zone>.<project-id>" >&2
    exit 1
fi

# Parse the hostname format: <vm-name>.<zone>.<project-id>
# Handle project IDs that may contain dots
VM_NAME=$(echo "$FULL_HOST" | cut -d. -f1)
ZONE=$(echo "$FULL_HOST" | cut -d. -f2)
PROJECT=$(echo "$FULL_HOST" | cut -d. -f3-)

if [ -z "$VM_NAME" ] || [ -z "$ZONE" ] || [ -z "$PROJECT" ]; then
    echo "ERROR: Invalid hostname format. Expected: <vm-name>.<zone>.<project-id>" >&2
    echo "Received: $FULL_HOST" >&2
    exit 1
fi

echo "Checking if VM $VM_NAME is running..." >&2

# Get instance status
STATUS=$(gcloud compute instances describe "$VM_NAME" --zone="$ZONE" --project="$PROJECT" --format="value(status)" 2>/dev/null)

if [ -z "$STATUS" ]; then
    echo "ERROR: VM $VM_NAME not found in zone $ZONE" >&2
    exit 1
fi

if [ "$STATUS" = "RUNNING" ]; then
    echo "VM $VM_NAME is already running" >&2
    exit 0
fi

echo "VM $VM_NAME is $STATUS. Starting..." >&2

# Start the instance
gcloud compute instances start "$VM_NAME" --zone="$ZONE" --project="$PROJECT" >&2

if [ $? -ne 0 ]; then
    echo "ERROR: Failed to start VM $VM_NAME" >&2
    exit 1
fi

# Wait for VM to be RUNNING
echo "Waiting for VM to be ready..." >&2
MAX_ATTEMPTS=60
ATTEMPT=0

while [ $ATTEMPT -lt $MAX_ATTEMPTS ]; do
    STATUS=$(gcloud compute instances describe "$VM_NAME" --zone="$ZONE" --project="$PROJECT" --format="value(status)" 2>/dev/null)

    if [ "$STATUS" = "RUNNING" ]; then
        echo "VM $VM_NAME is now running!" >&2
        # Wait additional time for SSH to be ready
        sleep 30
        exit 0
    fi

    sleep 5
    ATTEMPT=$((ATTEMPT + 1))
done

echo "ERROR: Timeout waiting for VM $VM_NAME to start" >&2
exit 1
