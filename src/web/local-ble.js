import { BLETransport } from './ble.js?v=105';

// Present WebSocket notifications to the same listeners as Web Bluetooth.
class BridgeNotifications extends EventTarget {
  deliver(value) {
    this.value = value;
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

export class LocalBLETransport extends BLETransport {
  isConnected() {
    return this.connected && this.socket?.readyState === WebSocket.OPEN;
  }

  connect({ showAllDevices = false } = {}) {
    return new Promise((resolve, reject) => {
      const url = new URL('/bluetooth', location.href);
      url.protocol = 'ws:';
      if (showAllDevices) url.searchParams.set('all', '1');
      const socket = this.socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
      this.pending = [];
      this.earlyReplies = [];
      let error = new Error('Printer disconnected. Check the local server and try again.');

      socket.onmessage = ({ data }) => {
        if (data instanceof ArrayBuffer) {
          const value = new DataView(data);
          this.handleNotification({ target: { value } });
          // BLE can reply before the server acknowledges the write. The
          // protocol's wait listener is installed only after send() resolves.
          if (this.pending.length) this.earlyReplies.push(value);
          else this.notifyChar?.deliver(value);
          return;
        }
        const message = JSON.parse(data);
        if (message.error) {
          error = new Error(message.error);
          socket.close();
        } else if (message.printers) {
          this.choosePrinter(message.printers, () => {
            error = new Error('Printer selection cancelled');
            socket.close();
          });
        } else if (message.connected) {
          this.device = { name: message.connected };
          this.notifyChar = message.notifications ? new BridgeNotifications() : null;
          this.connected = true;
          resolve(true);
        } else if (message.ok) {
          this.pending.shift().resolve();
        }
      };
      socket.onclose = () => {
        this.dialog?.remove();
        reject(error);
        for (const write of this.pending) write.reject(error);
        this.pending = [];
        if (this.connected) {
          this.connected = false;
          this.onDisconnect?.();
        }
      };
    });
  }

  choosePrinter(names, onCancel) {
    const dialog = this.dialog = document.createElement('dialog');
    dialog.className = 'm-auto rounded-xl p-5 shadow-lg backdrop:bg-black/40';
    const title = document.createElement('h2');
    title.className = 'font-bold mb-3';
    title.textContent = 'Choose a Bluetooth printer';
    dialog.append(title);
    names.forEach((name, index) => {
      const button = document.createElement('button');
      button.className = 'block w-full p-3 mb-2 rounded-lg bg-blue-600 text-white';
      button.textContent = name;
      button.onclick = () => {
        this.socket.send(String(index));
        dialog.remove();
      };
      dialog.append(button);
    });
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    cancel.onclick = () => dialog.close();
    dialog.append(cancel);
    dialog.onclose = onCancel;
    document.body.append(dialog);
    dialog.showModal();
  }

  send(data) {
    if (!this.isConnected()) return Promise.reject(new Error('Printer disconnected'));
    this.earlyReplies = [];
    return new Promise((resolve, reject) => {
      this.socket.send(new Uint8Array(data));
      this.pending.push({ resolve, reject });
    });
  }

  waitForResponse(timeout) {
    return this.waitWithReplies(super.waitForResponse(timeout));
  }

  waitForPrintComplete(timeout) {
    return this.waitWithReplies(super.waitForPrintComplete(timeout));
  }

  waitWithReplies(result) {
    for (const value of this.earlyReplies) this.notifyChar?.deliver(value);
    this.earlyReplies = [];
    return result;
  }

  async disconnect() {
    this.connected = false;
    this.socket?.close();
  }
}
