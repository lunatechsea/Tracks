resource "aws_cognito_user_pool" "main" {
  name                     = local.name
  deletion_protection      = var.deletion_protection ? "ACTIVE" : "INACTIVE"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = "OFF"

  username_configuration {
    case_sensitive = false
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = false
    temporary_password_validity_days = 7
  }

  schema {
    name                = "email"
    attribute_data_type = "String"
    required            = true
    mutable             = true
    string_attribute_constraints {
      min_length = 0
      max_length = 2048
    }
  }

  schema {
    name                = "name"
    attribute_data_type = "String"
    required            = false
    mutable             = true
    string_attribute_constraints {
      min_length = 0
      max_length = 2048
    }
  }

  admin_create_user_config {
    allow_admin_create_user_only = true

    invite_message_template {
      email_subject = "You're invited to Tracks"
      email_message = <<-EOT
        <p>You've been invited to Tracks, a private space for sharing tracks with your collaborators.</p>
        <p>Sign in at <a href="https://${var.app_host}/sign-in">https://${var.app_host}/sign-in</a> with:</p>
        <p>Email: {username}<br>Temporary password: {####}</p>
        <p>You'll choose your own password the first time you sign in. The temporary password expires in 7 days.</p>
      EOT
      # Unused (invites go by email), but the provider otherwise sends an
      # empty SMS template, which CreateUserPool rejects.
      sms_message = "Your Tracks username is {username} and temporary password is {####}."
    }
  }

  verification_message_template {
    default_email_option = "CONFIRM_WITH_CODE"
    email_subject        = "Your Tracks verification code"
    email_message        = "Your Tracks verification code is {####}."
  }

  email_configuration {
    email_sending_account  = "DEVELOPER"
    source_arn             = aws_sesv2_email_identity.main.arn
    from_email_address     = local.mail_from
    reply_to_email_address = var.reply_to_address
  }
}

resource "aws_cognito_user_pool_client" "spa" {
  name                                 = "${local.name}-spa"
  user_pool_id                         = aws_cognito_user_pool.main.id
  generate_secret                      = false
  explicit_auth_flows                  = ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true
  supported_identity_providers         = ["COGNITO"]
  allowed_oauth_flows_user_pool_client = false
  access_token_validity                = 60
  id_token_validity                    = 60
  refresh_token_validity               = 30

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

# The API reads this group from the `cognito:groups` claim. Membership is
# managed only by infra/scripts/set-admin.sh.
resource "aws_cognito_user_group" "admins" {
  user_pool_id = aws_cognito_user_pool.main.id
  name         = "admins"
  description  = "Tracks platform admins. Managed by infra/scripts/set-admin.sh."
}
