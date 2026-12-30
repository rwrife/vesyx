import http from "node:http";
import { directBackend, NetStack, type NetBackend, type NetConnectionEvents } from "unkernel";
import { describe, expect, it, vi } from "vitest";
import { budgetBackend, NetBudgetExceededError } from "../src/backend/net-budget.js";
import { SandboxSession } from "../src/backend/session.js";

const bytes = (n: number) => new Uint8Array(n);
const tick = () => new Promise((r) => setTimeout(r, 0));

/** An in-memory upstream that records what the guest sent and lets the test push data back. */
function fakeUpstream() {
  const tcp: Array<{ ev: NetConnectionEvents; written: number; destroyed: boolean }> = [];
  const udp: Array<{ onMessage: (d: Uint8Array) => void; sent: number; closed: boolean }> = [];
  const backend: NetBackend = {
    connect(_addr, ev) {
      const flow = { ev, written: 0, destroyed: false };
      tcp.push(flow);
      queueMicrotask(() => ev.onConnect());
      return {
        write: (d) => { flow.written += d.length; },
        end() {},
        destroy: () => { flow.destroyed = true; },
        pause() {},
        resume() {},
        buffered: 0,
      };
    },
    udp(_addr, ev) {
      const flow = { onMessage: ev.onMessage, sent: 0, closed: false };
      udp.push(flow);
      return { send: (d) => { flow.sent += d.length; }, close: () => { flow.closed = true; } };
    },
    lookup: async () => ["93.184.216.34"],
    ping: async () => true,
  };
  return { backend, tcp, udp };
}

function guestEvents() {
  const ev = { onConnect: vi.fn(), onData: vi.fn(), onEnd: vi.fn(), onDrain: vi.fn(), onClose: vi.fn() };
  return ev;
}

describe("network budget backend", () => {
  it("carries traffic under the budget and counts both directions", async () => {
    const up = fakeUpstream();
    const net = budgetBackend(up.backend, { maxBytes: 100 });
    const ev = guestEvents();
    const conn = net.connect({ host: "1.2.3.4", port: 80 }, ev);
    await tick();
    conn.write(bytes(30));
    up.tcp[0]!.ev.onData(bytes(40));
    const sock = net.udp!({ host: "1.2.3.4", port: 53 }, { onMessage: vi.fn(), onClose: vi.fn() });
    sock.send(bytes(10));
    up.udp[0]!.onMessage(bytes(20));

    expect(ev.onConnect).toHaveBeenCalledOnce();
    expect(ev.onData).toHaveBeenCalledOnce();
    expect(up.tcp[0]!.written).toBe(30);
    expect(up.udp[0]!.sent).toBe(10);
    expect(net.usage).toEqual({ sentBytes: 40, receivedBytes: 60 });
    expect(net.exceeded).toBe(false);
    expect(await net.lookup("example.com")).toEqual(["93.184.216.34"]);
  });

  it("drops the chunk that would cross the limit and closes every open flow", async () => {
    const up = fakeUpstream();
    const onExceeded = vi.fn();
    const net = budgetBackend(up.backend, { maxBytes: 100, onExceeded });
    const a = guestEvents();
    const b = guestEvents();
    const udpClose = vi.fn();
    const connA = net.connect({ host: "1.2.3.4", port: 80 }, a);
    net.connect({ host: "5.6.7.8", port: 443 }, b);
    net.udp!({ host: "1.2.3.4", port: 53 }, { onMessage: vi.fn(), onClose: udpClose });
    await tick();

    connA.write(bytes(60));
    up.tcp[1]!.ev.onData(bytes(40)); // exactly at the limit: still delivered
    expect(b.onData).toHaveBeenCalledOnce();
    expect(net.exceeded).toBe(false);

    connA.write(bytes(1)); // would cross: dropped, budget trips
    expect(up.tcp[0]!.written).toBe(60);
    expect(net.exceeded).toBe(true);
    expect(onExceeded).toHaveBeenCalledExactlyOnceWith({ sentBytes: 60, receivedBytes: 40 });
    expect(up.tcp.every((f) => f.destroyed)).toBe(true);
    expect(up.udp[0]!.closed).toBe(true);

    await tick();
    for (const close of [a.onClose, b.onClose, udpClose]) {
      expect(close).toHaveBeenCalledOnce();
      const err = close.mock.calls[0]![0] as NetBudgetExceededError;
      expect(err).toBeInstanceOf(NetBudgetExceededError);
      expect(err.code).toBe("ECONNRESET");
      expect(err.message).toBe("network budget of 100 bytes exceeded");
    }

    // Late upstream events after the trip never reach the guest.
    up.tcp[1]!.ev.onData(bytes(1));
    up.tcp[1]!.ev.onClose(null);
    expect(b.onData).toHaveBeenCalledOnce();
    expect(b.onClose).toHaveBeenCalledOnce();
    expect(net.usage).toEqual({ sentBytes: 60, receivedBytes: 40 });
  });

  it("refuses new connections, datagram flows, lookups and pings once tripped", async () => {
    const up = fakeUpstream();
    const net = budgetBackend(up.backend, { maxBytes: 10 });
    net.udp!({ host: "1.2.3.4", port: 53 }, { onMessage: vi.fn(), onClose: vi.fn() }).send(bytes(11));
    expect(net.exceeded).toBe(true);

    const ev = guestEvents();
    net.connect({ host: "1.2.3.4", port: 80 }, ev);
    const udpClose = vi.fn();
    net.udp!({ host: "1.2.3.4", port: 53 }, { onMessage: vi.fn(), onClose: udpClose });
    await tick();
    expect(up.tcp).toHaveLength(0);
    expect(up.udp).toHaveLength(1);
    expect(ev.onConnect).not.toHaveBeenCalled();
    expect((ev.onClose.mock.calls[0]![0] as NetBudgetExceededError).code).toBe("ECONNREFUSED");
    expect((udpClose.mock.calls[0]![0] as NetBudgetExceededError).code).toBe("ECONNREFUSED");
    await expect(net.lookup("example.com")).rejects.toThrow(NetBudgetExceededError);
    expect(await net.ping!("1.2.3.4", 100)).toBe(false);
  });

  it("stops tracking flows the guest or upstream closed, and validates the limit", async () => {
    const up = fakeUpstream();
    const net = budgetBackend(up.backend, { maxBytes: 5 });
    const closedByGuest = net.connect({ host: "1.2.3.4", port: 80 }, guestEvents());
    closedByGuest.destroy();
    const ev = guestEvents();
    net.connect({ host: "1.2.3.4", port: 81 }, ev);
    up.tcp[1]!.ev.onClose(null);
    expect(ev.onClose).toHaveBeenCalledExactlyOnceWith(null);

    net.connect({ host: "1.2.3.4", port: 82 }, guestEvents()).write(bytes(6));
    await tick();
    expect(ev.onClose).toHaveBeenCalledOnce();

    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => budgetBackend(up.backend, { maxBytes: bad })).toThrow(RangeError);
    }
  });
});

describe("network budget in a live VM", () => {
  it("lets a small download through and cuts off a large one", async () => {
    const big = Buffer.alloc(256 * 1024, 0x61);
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(req.url === "/big" ? big : "small-ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = addr && typeof addr === "object" ? addr.port : 0;
    const onExceeded = vi.fn();
    const net = budgetBackend(directBackend(), { maxBytes: 64 * 1024, onExceeded });
    const session = await SandboxSession.start({
      distro: "alpine",
      netDevice: new NetStack({ backend: net, hostLoopback: true }),
    });
    try {
      const sh = (cmd: string) => session.exec("/bin/sh", ["-c", cmd]);
      expect((await sh("for i in $(seq 1 60); do ip addr show eth0 2>/dev/null | grep -q '10.0.2.' && exit 0; sleep 0.05; done; exit 1")).exitCode).toBe(0);

      const small = await sh(`wget -qO- http://10.0.2.2:${port}/small`);
      expect(small.stdout).toBe("small-ok");
      expect(net.exceeded).toBe(false);

      const large = await sh(`{ wget -q -T 5 -O- http://10.0.2.2:${port}/big; echo "exit=$?" > /tmp/rc; } | wc -c; cat /tmp/rc`);
      expect(large.stdout).not.toContain("exit=0");
      expect(Number(large.stdout.trim().split("\n")[0])).toBeLessThan(big.length);
      expect(net.exceeded).toBe(true);
      expect(onExceeded).toHaveBeenCalledOnce();
      const { sentBytes, receivedBytes } = net.usage;
      expect(sentBytes + receivedBytes).toBeLessThanOrEqual(64 * 1024);

      const after = await sh(`wget -q -T 5 -O- http://10.0.2.2:${port}/small; echo "exit=$?"`);
      expect(after.stdout).not.toContain("small-ok");
      expect(after.stdout).not.toContain("exit=0");
    } finally {
      await session.stop();
      server.close();
    }
  }, 60_000);
});
