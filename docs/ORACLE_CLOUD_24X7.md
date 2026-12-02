# 24/7 Free Cloud Deployment — Oracle Cloud Always Free (Zero Local PC Install)

Run the **Live Sports Broadcast Engine** 24/7/365 on **Oracle Cloud Always Free** (4 ARM vCPUs, 24 GB RAM, \$0/month forever) directly from your Windows browser — no software installed on your PC.

## Step 1: Create Your Free Oracle Cloud Account
1. Open https://www.oracle.com/cloud/free/ and click **Start for free**.
2. Sign up (Oracle verifies with a card but does **not** charge Always Free resources).

## Step 2: Create a Free 24/7 Ubuntu VM (Browser Only)
1. In Oracle Cloud Console, go to **Compute → Instances → Create Instance**.
2. **Name:** `live-sports-broadcast-24x7`
3. **Image and Shape → Change Image:** Select **Canonical Ubuntu 24.04** (Always Free-eligible).
4. **Image and Shape → Change Shape:** Select **Ampere → `VM.Standard.A1.Flex`** → set **4 OCPUs** and **24 GB RAM** (100% Always Free).
   - *(If Ampere is temporarily out of capacity in your region, choose `VM.Standard.E2.1.Micro` or try another Availability Domain.)*
5. **Add SSH Keys:** Click **Save Private Key** (keep this `.key` file safe — you'll upload it in Oracle's browser Cloud Shell in Step 4).
6. Click **Create** and wait ~60 seconds until the instance shows **Running**, then copy its **Public IP Address**.

## Step 3: Open Port 4040 in Oracle Cloud Firewall
1. On your Instance page, click your **Subnet** link → click **Default Security List**.
2. Click **Add Ingress Rules**:
   - **Source CIDR:** `0.0.0.0/0`
   - **IP Protocol:** `TCP`
   - **Destination Port Range:** `4040`
3. Click **Add Ingress Rules**.

## Step 4: Connect via Browser Cloud Shell & Run the 1-Command Installer
1. In the top-right bar of Oracle Cloud Console, click the **Cloud Shell** icon (`>_`) — opens a Linux terminal right inside your Windows browser.
2. Click the Cloud Shell menu (**Actions → Upload**) and upload the `.key` file you saved in Step 2.
3. Connect to your VM:
   ```bash
   chmod 600 ~/ssh-key-*.key
   ssh -i ~/ssh-key-*.key ubuntu@<YOUR-ORACLE-PUBLIC-IP>
   ```
4. Paste this **single command** to install Docker, open the OS firewall, clone your repo, enter your YouTube/TikTok stream keys, and launch 24/7:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/Engr-Jalal-Saleem/live-sports-broadcast-engine/main/scripts/install-oracle-24x7.sh | bash
   ```

## Step 5: Control Your 24/7 Broadcast from Any Browser
Open in Chrome/Edge on Windows or your phone:
- **Operator Control Room:** `http://<YOUR-ORACLE-PUBLIC-IP>:4040/operator`
- **16:9 Live Preview:** `http://<YOUR-ORACLE-PUBLIC-IP>:4040/broadcast/16x9`
- **9:16 TikTok Preview:** `http://<YOUR-ORACLE-PUBLIC-IP>:4040/broadcast/9x16`

The container runs with `restart: unless-stopped`, so it stays live **24/7** even when your PC is off or the VM reboots.
