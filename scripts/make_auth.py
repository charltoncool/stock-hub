"""部署時由 GitHub Actions 執行：把 Secret「APP_PASSWORD」轉成雜湊寫入 auth.json。
密碼本身不會出現在網站或程式裡。沒設定 Secret 時不產生 auth.json（網站不上鎖）。"""
import hashlib, json, os, sys

pw = os.environ.get("APP_PASSWORD", "").strip()
path = sys.argv[1] if len(sys.argv) > 1 else "auth.json"
if not pw:
    print("未設定 APP_PASSWORD，網站不上鎖")
    if os.path.exists(path):
        os.remove(path)
    sys.exit(0)
salt = hashlib.sha256(("haiwai-radar:" + pw).encode()).hexdigest()[:32]
it = 300000
h = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), it).hex()
json.dump({"salt": salt, "iter": it, "hash": h}, open(path, "w"))
print("已產生登入設定")
