/**
 * Amplify Auth configuration. The NEXT_PUBLIC_* values are baked into the
 * static export by scripts/deploy.sh, which reads them from the backend's
 * /tracks/<env>/* SSM parameters.
 *
 * For local dev, put the same values in frontend/.env.local (see .env.example).
 */
import { Amplify } from 'aws-amplify';

const USER_POOL_ID = process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID ?? '';
const APP_CLIENT_ID = process.env.NEXT_PUBLIC_COGNITO_APP_CLIENT_ID ?? '';

let configured = false;

export function configureAmplify(): void {
  if (configured || !USER_POOL_ID || !APP_CLIENT_ID) return;
  Amplify.configure({
    Auth: {
      Cognito: {
        userPoolId: USER_POOL_ID,
        userPoolClientId: APP_CLIENT_ID,
        loginWith: { email: true },
      },
    },
  });
  configured = true;
}

export function isAuthConfigured(): boolean {
  return Boolean(USER_POOL_ID && APP_CLIENT_ID);
}
