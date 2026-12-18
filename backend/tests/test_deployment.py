import pytest

from app.config import Settings, validate_deployment


def test_production_settings_fail_closed_without_disclosing_values():
    config = Settings(_env_file=None, app_env="production", debug=False, sms_provider="startmessaging",
                      startmessaging_api_key="fake-private-token", jwt_secret="x" * 40,
                      app_encryption_key="test", master_otp="")
    validate_deployment(config, "production")
    for change in ({"debug": True}, {"app_env": "dev"}, {"master_otp": "123456"},
                   {"sms_provider": "mock"}, {"startmessaging_api_key": " "},
                   {"messagecentral_customer_id": "unpaired"}):
        with pytest.raises(ValueError) as error:
            validate_deployment(config.model_copy(update=change), "production")
        assert "fake-private-token" not in str(error.value)


def test_staging_requires_mock_and_matching_target():
    config = Settings(_env_file=None, app_env="staging", debug=True, sms_provider="mock")
    validate_deployment(config, "staging")
    with pytest.raises(ValueError):
        validate_deployment(config, "production")
    with pytest.raises(ValueError):
        validate_deployment(config.model_copy(update={"startmessaging_api_key": "fake"}), "staging")
