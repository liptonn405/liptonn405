import base64
import hashlib
import re
from urllib.parse import urlencode

import requests

AUTHORIZE_URL = "https://oauth.yandex.ru/authorize"
TOKEN_URL = "https://oauth.yandex.ru/token"
PROFILE_URL = "https://login.yandex.ru/info"
AVATAR_BASE = "https://avatars.yandex.net/get-yapic"
AVATAR_ID = re.compile(r"[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)?")
TIMEOUT = (3, 5)
OAUTH_ERROR_CODES = {"invalid_scope", "invalid_client", "unauthorized_client", "invalid_grant", "bad_verification_code"}


class YandexAuthError(Exception):
    """The provider response was rejected or unavailable."""

    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


class YandexOAuth:
    def __init__(self, client_id, client_secret, redirect_uri, *, request_avatar=False):
        self.client_id = client_id
        self.client_secret = client_secret
        self.redirect_uri = redirect_uri
        self.request_avatar = request_avatar

    @property
    def configured(self):
        return bool(self.client_id and self.client_secret and self.redirect_uri)

    def authorization_url(self, state, verifier):
        digest = hashlib.sha256(verifier.encode("ascii")).digest()
        challenge = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
        query = {
            "response_type": "code",
            "client_id": self.client_id,
            "redirect_uri": self.redirect_uri,
            "scope": "login:info",
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
        if self.request_avatar:
            query["optional_scope"] = "login:avatar"
        return AUTHORIZE_URL + "?" + urlencode(query)

    @staticmethod
    def get_json(response, stage):
        if response.status_code != 200:
            code = None
            try:
                error = response.json()
            except ValueError:
                error = None
            if isinstance(error, dict) and isinstance(error.get("error"), str) and error["error"] in OAUTH_ERROR_CODES:
                code = error["error"]
            raise YandexAuthError(f"Yandex {stage} returned HTTP {response.status_code}.", code)
        data = response.json()
        if not isinstance(data, dict):
            raise YandexAuthError("Invalid response from Yandex.")
        return data

    def fetch_profile(self, code, verifier):
        try:
            token_info = self.get_json(requests.post(
                TOKEN_URL,
                auth=(self.client_id, self.client_secret),
                data={"grant_type": "authorization_code", "code": code, "code_verifier": verifier},
                timeout=TIMEOUT,
                allow_redirects=False,
            ), "token exchange")
            token = token_info.get("access_token")
            if not isinstance(token, str) or not re.fullmatch(r"[!-~]{1,2048}", token):
                raise YandexAuthError("Missing or invalid access token.")

            data = self.get_json(requests.get(
                PROFILE_URL,
                headers={"Authorization": "OAuth " + token},
                params={"format": "json"},
                timeout=TIMEOUT,
                allow_redirects=False,
            ), "profile request")
        except (requests.RequestException, ValueError):
            raise YandexAuthError("Yandex request failed.") from None

        if data.get("client_id") != self.client_id:
            raise YandexAuthError("Profile belongs to a different application.")
        user_id = data.get("id")
        if not isinstance(user_id, str) or not user_id or len(user_id) > 128:
            raise YandexAuthError("Missing or invalid profile ID.")

        name = data.get("display_name")
        name = " ".join(name.split())[:100] if isinstance(name, str) else ""
        avatar_id = data.get("default_avatar_id")
        avatar_url = None
        if (
            data.get("is_avatar_empty") is False
            and isinstance(avatar_id, str) and len(avatar_id) <= 128 and AVATAR_ID.fullmatch(avatar_id)
        ):
            avatar_url = f"{AVATAR_BASE}/{avatar_id}/islands-68"

        return {"id": user_id, "display_name": name or "Пользователь Яндекса", "avatar_url": avatar_url}
