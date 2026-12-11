import jwt
from sqlalchemy import update

from app.config import settings
from app.database import SessionLocal
from app.models import OtpChallenge
from conftest import TEST_OTP
from helpers import add_customer


def test_otp_bound_expiring_single_use(client):
    mobile = '9988776651'
    vid = client.post('/api/v1/auth/otp/request', json={'mobile': mobile}).json()['verificationId']
    def verify(id=vid, phone=mobile, code=TEST_OTP):
        return client.post('/api/v1/auth/otp/verify', json={'verificationId': id, 'mobile': phone, 'otp': code})
    assert verify(id='nonexistent').status_code == 400
    assert verify(phone='9988776652').status_code == 400
    with SessionLocal() as db:  # expired: the challenge is a database row, not process memory
        db.execute(update(OtpChallenge).where(OtpChallenge.id == vid).values(expires_at='2000-01-01T00:00:00+00:00'))
        db.commit()
    assert verify().json()['code'] == 'otp_expired'
    vid2 = client.post('/api/v1/auth/otp/request', json={'mobile': mobile}).json()['verificationId']
    assert verify(id=vid2).status_code == 200
    assert verify(id=vid2).json()['code'] == 'otp_expired'  # single use


def test_otp_attempt_limit(client):
    mobile = '9988776653'
    vid = client.post('/api/v1/auth/otp/request', json={'mobile': mobile}).json()['verificationId']
    codes = [client.post('/api/v1/auth/otp/verify', json={'verificationId': vid, 'mobile': mobile, 'otp': '000000'}).json()['code']
             for _ in range(3)]
    assert codes == ['otp_wrong', 'otp_wrong', 'otp_expired']  # 3 tries, then the code is dead
    assert client.post('/api/v1/auth/otp/verify', json={'verificationId': vid, 'mobile': mobile, 'otp': TEST_OTP}).status_code == 400


def test_production_auth_fails_closed(client, monkeypatch):
    monkeypatch.setattr(settings, 'debug', False)  # no SMS key and not debug: no dev sender, no code
    r = client.post('/api/v1/auth/otp/request', json={'mobile': '9988776654'})
    assert (r.status_code, r.json()['code'], r.json()['detail']) == (503, 'otp_send_failed', 'Could not send the code — try again.')


def test_token_requires_expiry(client, user):
    token = jwt.encode({'sub': 'anything'}, settings.jwt_secret, algorithm='HS256')
    assert client.get('/api/v1/incomes', headers={'Authorization': f'Bearer {token}'}).status_code == 401


def test_entry_date_id_and_upload_validation(client, user):
    body = dict(amount='20', category='Sales', date='2026-02-30', client_id='a')
    assert client.post('/api/v1/incomes', headers=user.headers, data=body).status_code == 422
    body.update(date='2026-09-15', client_id=' ')
    assert client.post('/api/v1/incomes', headers=user.headers, data=body).status_code == 422
    body['client_id'] = 'upload-test'
    assert client.post('/api/v1/incomes', headers=user.headers, data=body,
                       files={'attachment': ('bad.html', b'<script>x</script>', 'text/html')}).status_code == 422
    customer = add_customer(client, user.headers)
    assert client.post(f"/api/v1/customers/{customer['id']}/ledger", headers=user.headers,
                       data=dict(type='credit', amount=20, date='invalid', client_id='bad')).status_code == 422
