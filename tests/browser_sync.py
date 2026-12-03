"""Browser integration test. Serve the repository at http://localhost:3000."""
import os
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

BASE = os.environ.get("ANGIOLE_TEST_URL", "http://localhost:3000/")
OWNER = "a1091e00-0000-4000-8000-000000000001"
PASSWORD = "esempio-password-test"
RECORDS = {}


def supabase(route):
    request = route.request
    headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "apikey, authorization, content-type, prefer",
        "access-control-allow-methods": "GET, POST, OPTIONS",
    }
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=headers)
    if "/auth/" in request.url:
        assert request.post_data_json.get("password", PASSWORD) == PASSWORD
        return route.fulfill(headers=headers, json={
            "access_token": "access", "refresh_token": "refresh",
            "expires_in": 3600, "user": {"id": OWNER},
        })
    assert request.headers["authorization"] == "Bearer access"
    if request.method == "POST":
        for row in request.post_data_json:
            assert row["owner_id"] == OWNER
            RECORDS.setdefault(row["id"], row)
        return route.fulfill(status=201, headers=headers)
    params = parse_qs(urlsplit(request.url).query)
    assert params["owner_id"] == ["eq." + OWNER]
    cursor = params.get("id", ["gt."])[0][3:]
    return route.fulfill(headers=headers, json=[
        RECORDS[key] for key in sorted(RECORDS) if key > cursor
    ][:100])


def login(page):
    page.locator("#cloudEmail").fill("operatore@example.test")
    page.locator("#cloudPassword").fill(PASSWORD)
    page.locator("#cloudSubmit").click()
    expect(page.locator("#app")).to_be_visible()


def register(page, product):
    page.locator('#entry [name="Prodotto"]').fill(product)
    for field in ("Lotto", "Conservazione", "Operatore"):
        page.locator(f'#entry [name="{field}"]').fill("Controllo")
    for field, value in {
        "Apertura": "2026-12-01T10:00",
        "Preparazione": "2026-12-01T11:00",
        "Scadenza originale": "2026-12-05T11:00",
        "Consumare entro": "2026-12-04T11:00",
    }.items():
        page.locator(f'#entry [name="{field}"]').fill(value)
    page.get_by_role("button", name="Registra", exact=True).click()


def edit(page, name):
    page.get_by_role("button", name="Modifica", exact=True).first.click()
    page.locator('#entry [name="Prodotto"]').fill(name)
    page.get_by_role("button", name="Salva modifica").click()
    expect(page.locator("#registerRows").get_by_text(name, exact=True)).to_be_visible()


def sync(page):
    page.wait_for_function("!busy && !syncing")
    page.evaluate("syncCloud()")
    expect(page.locator("#syncState")).to_contain_text("Sincronizzato")


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"),
        args=["--no-sandbox"],
    )
    phone, tablet = [browser.new_context(
        viewport={"width": width, "height": 900}, has_touch=True
    ) for width in (390, 820)]
    for context in (phone, tablet):
        context.route("https://*.supabase.co/**", supabase)

    a, b = phone.new_page(), tablet.new_page()
    for page in (a, b):
        page.goto(BASE)
        login(page)
        sync(page)
        page.get_by_role("button", name="Etichette", exact=True).click()

    register(a, "Impasto")
    sync(a)
    sync(b)
    expect(b.locator("#registerRows").get_by_text("Impasto", exact=True)).to_be_visible()

    a.evaluate("navigator.serviceWorker.ready")
    a.wait_for_function("navigator.serviceWorker.controller !== null")
    phone.set_offline(True)
    edit(a, "Impasto iPhone")
    expect(a.locator("#syncState")).to_contain_text("Offline")
    a.reload(wait_until="domcontentloaded")
    login(a)
    a.get_by_role("button", name="Etichette", exact=True).click()
    expect(a.locator("#registerRows").get_by_text("Impasto iPhone")).to_be_visible()
    edit(b, "Impasto iPad")
    sync(b)
    phone.set_offline(False)
    expect(a.locator("#registerRows").get_by_text("Impasto iPad")).to_be_visible()
    expect(a.get_by_text("Versione in conflitto")).to_have_count(2)

    with a.expect_download() as label:
        a.get_by_role("button", name="Etichetta PNG").first.click()
        a.get_by_role("button", name="Salva PNG").click()
    with open(label.value.path(), "rb") as png:
        assert png.read(24) == b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x01\x90\x00\x00\x00\xf0"
    a.get_by_role("button", name="Chiudi").click()
    a.once("dialog", lambda dialog: dialog.accept())
    a.get_by_role("button", name="Mantieni questa versione").first.click()
    sync(a)
    sync(b)
    expect(b.get_by_text("Versione in conflitto")).to_have_count(0)
    expect(b.locator("#registerRows tr")).to_have_count(1)

    a.get_by_role("button", name="Backup", exact=True).click()
    a.locator("#backupPassword").fill(PASSWORD)
    with a.expect_download() as backup:
        a.get_by_role("button", name="Esporta backup cifrato").click()
    with open(backup.value.path()) as exported:
        assert "Impasto" not in exported.read()
    a.locator("#restoreFile").set_input_files(backup.value.path())
    a.locator("#restorePassword").fill(PASSWORD)
    a.once("dialog", lambda dialog: dialog.accept())
    a.get_by_role("button", name="Ripristina", exact=True).click()
    expect(a.get_by_role("heading", name="Panoramica")).to_be_visible()
    sync(a)
    sync(b)
    expect(b.locator("#registerRows tr")).to_have_count(2)

    a.get_by_role("button", name="Blocca", exact=True).click()
    a.evaluate("""localStorage.setItem('angiole-manager-v1', JSON.stringify({
        Pulizie: [{Area: 'Archivio precedente'}]
    }))""")
    login(a)
    a.get_by_role("button", name="Backup", exact=True).click()
    a.once("dialog", lambda dialog: dialog.accept())
    a.get_by_role("button", name="Importa archivio locale").click()
    expect(a.locator("#saveState")).to_contain_text("Archivio importato")
    assert a.evaluate("localStorage.getItem('angiole-manager-v1')") is None
    sync(a)
    sync(b)
    b.get_by_role("button", name="Pulizie", exact=True).click()
    expect(b.locator("#registerRows tr")).to_have_count(1)
    browser.close()

print("Browser integration passed")
