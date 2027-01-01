#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Loopback mail, HTTPS and SOCKS fixtures. Events never contain message bodies."""
import asyncio
import base64
import hashlib
import hmac
import json
from pathlib import Path
import socket
import ssl
import struct
import sys
import time
import secrets
import signal
from urllib.parse import parse_qs
import xml.etree.ElementTree as ET

config = json.loads(Path(sys.argv[1]).read_text())

def event(kind, **fields):
    with open(config["events"], "a") as stream:
        stream.write(json.dumps({"time": time.time(), "kind": kind, **fields}) + "\n")


def tls_context():
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(config["cert"], config["key"])
    return context


async def imap(reader, writer):
    peer, connection = writer.get_extra_info("peername")
    host = writer.get_extra_info("sockname")[0]
    event("imap", peer=peer, host=host, connection=connection)
    # The greeting comes in two parts, as it may from a real server behind a tunnel.
    writer.write(b"* ")
    await writer.drain()
    await asyncio.sleep(.3)
    writer.write(b"PREAUTH [CAPABILITY IMAP4rev1] ready\r\n")
    await writer.drain()
    asyncio.get_running_loop().call_later(8, writer.transport.abort)
    try:
        while line := await reader.readline():
            parts = line.decode().strip().split(" ", 2)
            if len(parts) < 2:
                continue
            # IMAP commands are case-insensitive; Thunderbird sends them in lower case.
            tag, command = parts[0], parts[1].upper()
            output = []
            if command == "CAPABILITY":
                output = ["* CAPABILITY IMAP4rev1"]
            elif command in ("LIST", "LSUB"):
                output = [f'* {command} () "/" INBOX']
            elif command in ("SELECT", "EXAMINE"):
                output = ["* 0 EXISTS", "* 0 RECENT", "* OK [UIDVALIDITY 1] ready", "* OK [UIDNEXT 1] ready", "* FLAGS (\\Seen)"]
            elif command == "STATUS":
                output = ["* STATUS INBOX (MESSAGES 0 UIDNEXT 1 UIDVALIDITY 1 UNSEEN 0 RECENT 0)"]
            output.append(f"{tag} OK done")
            writer.write(("\r\n".join(output) + "\r\n").encode())
            await writer.drain()
    except (OSError, ValueError):
        pass
    finally:
        event("imap_closed", peer=peer, host=host, connection=connection)
        writer.close()


async def imap_password(reader, writer):
    # An IMAP server that asks for a password: no PREAUTH. Records that a login arrived, never its arguments.
    peer, host = writer.get_extra_info("peername")[0], writer.get_extra_info("sockname")[0]
    event("imap_password", peer=peer, host=host)
    writer.write(b"* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n")
    await writer.drain()
    asyncio.get_running_loop().call_later(30, writer.transport.abort)
    try:
        while line := await reader.readline():
            parts = line.decode().strip().split(" ", 2)
            if len(parts) < 2:
                continue
            tag, command = parts[0], parts[1].upper()
            if command in ("LOGIN", "AUTHENTICATE"):
                event("imap_login", peer=peer, host=host, command=command)
                writer.write(f"{tag} NO refused\r\n".encode())
            elif command == "CAPABILITY":
                writer.write(f"* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n{tag} OK done\r\n".encode())
            else:
                writer.write(f"{tag} OK done\r\n".encode())
            await writer.drain()
    except (OSError, ValueError):
        pass
    finally:
        writer.close()


async def spare(_reader, writer):
    # A port of the university host that no rule covers: every arrival is recorded.
    event("spare", peer=writer.get_extra_info("peername")[0], host=writer.get_extra_info("sockname")[0])
    writer.close()


async def smtp(reader, writer):
    peer = writer.get_extra_info("peername")[0]
    host = writer.get_extra_info("sockname")[0]
    event("smtp", peer=peer, host=host)
    writer.write(b"220 fake ESMTP\r\n")
    await writer.drain()
    data = False
    try:
        while line := await reader.readline():
            command = line[:4].upper()
            if data:
                if line == b".\r\n":
                    event("message", peer=peer, host=host, tls=bool(writer.get_extra_info("ssl_object")))
                    data = False
                    writer.write(b"250 queued\r\n")
            elif command == b"EHLO":
                writer.write(b"250-fake\r\n250-STARTTLS\r\n250 8BITMIME\r\n")
            elif command == b"STAR":
                writer.write(b"220 start TLS\r\n")
                await writer.drain()
                await writer.start_tls(tls_context())
                event("starttls", peer=peer, host=host)
            elif command == b"DATA":
                data = True
                writer.write(b"354 data\r\n")
            elif command == b"QUIT":
                writer.write(b"221 bye\r\n")
                await writer.drain()
                break
            else:
                writer.write(b"250 ok\r\n")
            await writer.drain()
    except (OSError, ValueError):
        pass
    finally:
        writer.close()


fixture_secrets = json.loads(sys.stdin.readline()) if len(sys.argv) == 2 else {}
sso_token = fixture_secrets.get("sso", secrets.token_urlsafe(18))
session_token = fixture_secrets.get("session", secrets.token_urlsafe(36))
opaque = '<opaque is-for="sg"><tunnel-group>unistud</tunnel-group><config-hash>fixture</config-hash></opaque>'
PERIOD = 10
used_codes = set()
sso_codes = set()


current_run = [None]


def mode():
    """Per-run gateway behaviour written by the test runner: changed page, refused codes."""
    path = Path(config["events"]).with_name("gateway-mode.json")
    value = json.loads(path.read_text()) if path.exists() else {}
    if value.get("run") != current_run[0]:
        current_run[0] = value.get("run")
        used_codes.clear()
        submitted.clear()
    return value


def current_code(offset=0):
    """RFC 6238 TOTP (SHA1, 6 digits, PERIOD seconds) from the fixture secret, as the real service checks it."""
    key = base64.b32decode(fixture_secrets["totp"])
    counter = int(time.time() // PERIOD) + offset
    mac = hmac.new(key, counter.to_bytes(8, "big"), hashlib.sha1).digest()
    offset_byte = mac[-1] & 0x0F
    return f"{(int.from_bytes(mac[offset_byte:offset_byte + 4], 'big') & 0x7FFFFFFF) % 1000000:06d}"


def page(body, action):
    return ('<!doctype html><html lang="de"><meta charset="utf-8"><title>Anmeldung</title><body>'
            '<form id="kc-form-login" method="post" action="' + action + '">' + body + '</form></body></html>')


def login_page(error=""):
    user = "user-email" if mode().get("changed") else "username"
    return page(error + f'<label for="{user}">E-Mail</label><input id="{user}" name="username" type="email" autofocus>'
                '<label for="password">Passwort</label><input id="password" name="password" type="password">'
                '<input type="submit" id="kc-login" name="login" value="Anmelden">'
                '<button type="button" id="kc-passkey">Mit Passkey anmelden</button>', "/auth/realms/UniGraz/password")


def otp_page(error=""):
    return page(error + '<label for="otp">Einmalcode</label><input id="otp" name="otp" inputmode="numeric" autocomplete="one-time-code">'
                '<input type="submit" id="kc-login" name="login" value="Anmelden">', "/auth/realms/UniGraz/otp")


def trust_page():
    return page('<p>Diesem Gerät 30 Tage vertrauen?</p><input id="device-name" name="deviceName" value="Linux">'
                '<button id="kc-trusted-device-yes" name="trusted-device" value="yes">Ja</button>'
                '<button id="kc-trusted-device-no" name="trusted-device" value="no">Nein</button>'
                '<button type="button" id="kc-passkey-register">Passkey registrieren</button>', "/auth/realms/UniGraz/trust")


async def https(reader, writer, role):
    try:
        header = (await reader.readuntil(b"\r\n\r\n")).decode()
        lines = header.split("\r\n")
        method, target, _ = lines[0].split(" ")
        path, _, query = target.partition("?")
        headers = {key.lower(): value for key, value in (line.split(": ", 1) for line in lines[1:] if ": " in line)}
        size = int(headers.get("content-length", "0"))
        body = (await reader.readexactly(size)).decode() if size else ""
        fields = parse_qs(body)
        status, extra, response, kind = "200 OK", "", "OK", "text/html; charset=utf-8"
        gateway = f'https://127.0.0.2:{config["https"]}'
        login = f'https://127.0.0.2:{config["login"]}'
        if role == "gateway" and method == "POST" and path == "/":
            xml = ET.fromstring(body)
            # As strict as the real gateway: without the XML declaration, version, device-id and, in a
            # reply, the empty session-token and session-id, it cannot parse the request.
            parsed = (body.startswith('<?xml version="1.0" encoding="UTF-8"?>') and xml.find("version") is not None
                      and xml.find("version").get("who") == "vpn" and xml.findtext("version") == "4.10.07061"
                      and xml.findtext("device-id") == "linux-64")
            if xml.get("type") == "auth-reply":
                order = [child.tag for child in xml]
                parsed = parsed and all(xml.find(tag) is not None and not (xml.findtext(tag) or "") for tag in ("session-token", "session-id"))
                parsed = parsed and "opaque" in order and all(order.index(tag) < order.index("opaque") for tag in ("session-token", "session-id"))
            else:
                parsed = parsed and xml.find("group-access") is not None and xml.findtext("capabilities/auth-method") == "single-sign-on-v2"
            # Both requests carry AnyConnect's headers.
            assert headers.get("user-agent") == "AnyConnect Linux_64 4.10.07061", headers.get("user-agent")
            assert headers.get("x-aggregate-auth") == "1" and headers.get("x-transcend-version") == "1", "headers"
            if not parsed:
                response = ('<?xml version="1.0" encoding="UTF-8"?><config-auth client="vpn" type="complete" aggregate-auth-version="2">'
                            '<error id="98" param1="" param2="">VPN Server could not parse request.</error></config-auth>')
                event("unparsed", type=xml.get("type"))
            elif xml.get("type") == "init":
                assert xml.findtext("group-select") == "Studierende", "group"
                if xml.find("client-cert-fail") is None:
                    response = '<?xml version="1.0" encoding="UTF-8"?><config-auth client="vpn" type="auth-request"><client-cert-request/></config-auth>'
                    event("certificate_question")
                else:
                    response = ('<?xml version="1.0" encoding="UTF-8"?><config-auth client="vpn" type="auth-request" aggregate-auth-version="2">' + opaque +
                                '<auth id="main"><title>Login</title><message>Please complete the authentication process in the AnyConnect Login window.</message>'
                                '<sso-v2-login>' + gateway + '/+CSCOE+/saml/sp/login?tgname=unistud&amp;acsamlcap=v2</sso-v2-login>'
                                '<sso-v2-login-final>' + gateway + '/+CSCOE+/saml_ac_login.html</sso-v2-login-final>'
                                '<sso-v2-token-cookie-name>acSamlv2Token</sso-v2-token-cookie-name>'
                                '<sso-v2-error-cookie-name>acSamlv2Error</sso-v2-error-cookie-name></auth>'
                                '<auth-method>single-sign-on-v2</auth-method></config-auth>')
                    if mode().get("init_changed"):
                        response = response.replace("single-sign-on-v2</auth-method>", "single-sign-on-v3</auth-method>")
                    event("group_selected", changed=bool(mode().get("init_changed")))
            else:
                assert xml.get("type") == "auth-reply", "type"
                assert xml.findtext("auth/sso-token") == sso_token, "sso token"
                returned = xml.find("opaque")
                assert returned is not None and returned.get("is-for") == "sg", "opaque"
                assert [(child.tag, child.text) for child in returned] == [("tunnel-group", "unistud"), ("config-hash", "fixture")], "opaque"
                response = ('<?xml version="1.0" encoding="UTF-8"?><config-auth client="vpn" type="complete" aggregate-auth-version="2">'
                            '<session-id>1</session-id><session-token>' + session_token + '</session-token>'
                            '<auth id="success"><message>Success</message></auth><config><vpn-base-config>'
                            '<server-cert-hash>sha256:fixture</server-cert-hash></vpn-base-config></config></config-auth>')
                event("auth_reply")
        elif role == "gateway" and path == "/+CSCOE+/saml/sp/login":
            assert parse_qs(query).get("tgname") == ["unistud"], "tunnel group"
            status, extra = "302 Found", f"Location: {login}/auth/realms/UniGraz/login\r\n"
            event("sso_start")
        elif role == "gateway" and path == "/+CSCOE+/saml/sp/acs":
            code = parse_qs(query).get("code", [""])[0]
            assert code in sso_codes, "saml code"
            sso_codes.discard(code)
            status = "302 Found"
            extra = (f"Location: {gateway}/+CSCOE+/saml_ac_login.html\r\n"
                     f"Set-Cookie: acSamlv2Token={sso_token}; Secure; HttpOnly; SameSite=Lax; Path=/\r\n")
            event("token_cookie")
        elif role == "gateway" and path == "/+CSCOE+/saml_ac_login.html":
            response = "Angemeldet"
            event("final_page")
        elif role == "login" and path == "/fixture-password":
            response = fixture_secrets["password"]
        elif role == "login" and path == "/fixture-code":
            response = current_code()
        elif role == "login" and path == "/fixture-otpauth":
            # What the user would paste from the enrolment QR code; a wrong secret on request.
            secret = fixture_secrets["totp"] if not mode().get("wrong_secret") else base64.b32encode(secrets.token_bytes(20)).decode()
            response = f"otpauth://totp/Fixture:student?secret={secret.lower()}&issuer=Fixture&period={PERIOD}"
        elif role == "login" and path == "/auth/realms/UniGraz/login" and mode().get("stall"):
            event("login_stalled")
            await asyncio.sleep(150)
            return
        elif role == "login" and path == "/auth/realms/UniGraz/login":
            submitted.clear()
            response = login_page()
            event("login_page", changed=bool(mode().get("changed")))
        elif role == "login" and path == "/auth/realms/UniGraz/password" and method == "POST":
            if fields.get("username") == ["fixture@edu.uni-graz.at"] and fields.get("password") == [fixture_secrets["password"]]:
                response = otp_page() if not mode().get("interstitial") else page(
                    '<p>Bitte bestätige die neuen Nutzungsbedingungen.</p><input type="checkbox" id="terms" name="terms">'
                    '<input type="submit" id="kc-accept" name="accept" value="Weiter">', "/auth/realms/UniGraz/terms")
                event("password_accepted")
            else:
                response = login_page('<p class="error">Ungültige Anmeldedaten.</p>')
                event("password_refused")
        elif role == "login" and path == "/auth/realms/UniGraz/otp" and method == "POST":
            code = fields.get("otp", [""])[0]
            refuse = mode().get("refuse", "none")
            valid = code in (current_code(), current_code(-1)) and code not in used_codes
            reused = code in used_codes
            used_codes.add(code)
            if refuse == "all" or (refuse == "first" and not any(e == "otp" for e in submitted)) or not valid:
                submitted.append("otp")
                response = otp_page('<p class="error">Ungültiger Code.</p>')
                event("otp_refused", reused=reused)
            else:
                submitted.append("otp")
                response = trust_page()
                event("otp_accepted")
        elif role == "login" and path == "/auth/realms/UniGraz/trust" and method == "POST":
            event("trust_answer", value=fields.get("trusted-device", [""])[0])
            code = secrets.token_hex(8)
            sso_codes.add(code)
            status, extra = "302 Found", f"Location: {gateway}/+CSCOE+/saml/sp/acs?code={code}\r\n"
        elif role == "twofa" and path == "/api/v1/twofaccounts/7/otp":
            if headers.get("authorization") != "Bearer " + fixture_secrets["twofa"] or "Mozilla" not in headers.get("user-agent", ""):
                status, response = "401 Unauthorized", "{}"
            else:
                assert headers.get("accept") == "application/json", "accept"
                response = json.dumps({"password": current_code(), "otp_type": "totp", "generated_at": int(time.time()), "period": PERIOD})
            kind = "application/json"
            event("twofa_request", status=status[:3])
        else:
            event("https", peer=writer.get_extra_info("peername")[0], role=role, path=path)
        data = response.encode()
        writer.write((f"HTTP/1.1 {status}\r\nContent-Length: {len(data)}\r\nContent-Type: {kind}\r\nCache-Control: no-store\r\n{extra}Connection: close\r\n\r\n").encode() + data)
        await writer.drain()
    except (OSError, ValueError, AssertionError, ET.ParseError) as error:
        event("gateway_failure", error=type(error).__name__, reason=str(error) if isinstance(error, AssertionError) else "parse")
    finally:
        writer.close()


submitted = []


async def pipe(reader, writer):
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    except OSError:
        pass
    finally:
        writer.close()


active_proxy_streams = set()
proxy_server = None


def drop_proxy():
    proxy_server.close()
    for writer in list(active_proxy_streams):
        writer.close()
    event("proxy_stopped")


async def socks(reader, writer):
    active_proxy_streams.add(writer)
    try:
        version, count = await reader.readexactly(2)
        await reader.readexactly(count)
        writer.write(b"\x05\x00")
        await writer.drain()
        version, command, _, kind = await reader.readexactly(4)
        if version != 5 or command != 1:
            raise ValueError
        if kind == 1:
            host = socket.inet_ntoa(await reader.readexactly(4))
        elif kind == 3:
            host = (await reader.readexactly((await reader.readexactly(1))[0])).decode()
        else:
            raise ValueError
        port = struct.unpack(">H", await reader.readexactly(2))[0]
        target = {"mail.uni.test": "127.0.0.2"}.get(host, host)
        if target not in ("127.0.0.2", "127.0.0.3"):
            raise ValueError("non_fixture_target")
        egress = sys.argv[3] if len(sys.argv) > 3 else "127.0.0.9"
        event("proxy", host=host, port=port, address_type=kind, egress=egress)
        remote, output = await asyncio.open_connection(target, port, local_addr=(egress, 0))
        active_proxy_streams.add(output)
        writer.write(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")
        await writer.drain()
        await asyncio.gather(pipe(reader, output), pipe(remote, writer))
    except (OSError, ValueError, asyncio.IncompleteReadError):
        writer.close()


async def main():
    global proxy_server
    servers = []
    if len(sys.argv) > 2:
        servers.append(await asyncio.start_server(socks, "127.0.0.1", int(sys.argv[2])))
    else:
        for host in ("127.0.0.2", "127.0.0.3"):
            servers.append(await asyncio.start_server(imap, host, config["imap"], ssl=tls_context()))
            servers.append(await asyncio.start_server(smtp, host, config["smtp"]))
            servers.append(await asyncio.start_server(spare, host, config["spare"]))
            servers.append(await asyncio.start_server(imap_password, host, config["imap_password"], ssl=tls_context()))
        for role in ("https", "login", "twofa"):
            handler = lambda reader, writer, role=role: https(reader, writer, "gateway" if role == "https" else role)
            servers.append(await asyncio.start_server(handler, "127.0.0.2", config[role], ssl=tls_context()))
        proxy_server = await asyncio.start_server(socks, "127.0.0.1", config["proxy"])
        asyncio.get_running_loop().add_signal_handler(signal.SIGUSR1, drop_proxy)
        servers.append(proxy_server)
    event("ready")
    await asyncio.Event().wait()


if __name__ == "__main__":
    asyncio.run(main())
