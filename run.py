"""Start the Coin Inventory server.

    python run.py            # serve on your network (phone + computer)
    python run.py --dev      # Flask debug server with auto-reload
"""
import socket
import sys

from app import config
from app.server import create_app


def lan_addresses():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    return sorted(ip for ip in ips if not ip.startswith("127."))


def main():
    app = create_app()
    print("\n  Coin Inventory")
    print(f"  Data folder : {config.DATA_DIR}")
    print(f"  This computer: http://localhost:{config.PORT}")
    for ip in lan_addresses():
        print(f"  Phone (same Wi-Fi): http://{ip}:{config.PORT}")
    if config.PASSWORD:
        print("  Password protection: ON")
    print("  Press Ctrl+C to stop.\n")

    if "--dev" in sys.argv:
        app.run(host=config.HOST, port=config.PORT, debug=True)
    else:
        from waitress import serve
        serve(app, host=config.HOST, port=config.PORT, threads=8)


if __name__ == "__main__":
    main()
