// Cognito lookups for adding members by email. Handlers depend
// on the `Directory` interface so unit tests can pass a fake.

import {
  AdminCreateUserCommand,
  AdminGetUserCommand,
  type AttributeType,
  CognitoIdentityProviderClient,
  UserNotFoundException,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';

export type DirectoryUser = { sub: string; email: string; name: string; invited: boolean };

export interface Directory {
  /**
   * The Tracks account for this email. Creates it if there's none, which
   * makes Cognito email an invitation; resends that invitation to an
   * account that never signed in.
   */
  findOrInvite(email: string, name?: string): Promise<DirectoryUser>;
  /** The email for a user's sub (their Cognito username), or undefined. */
  emailFor(sub: string): Promise<string | undefined>;
}

export function cognitoDirectory(userPoolId: string, client = new CognitoIdentityProviderClient({})): Directory {
  async function get(email: string) {
    try {
      return await client.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: email }));
    } catch (err) {
      if (err instanceof UserNotFoundException) return undefined;
      throw err;
    }
  }

  async function create(email: string, name: string | undefined, resend: boolean) {
    const attrs: AttributeType[] = [
      { Name: 'email', Value: email },
      { Name: 'email_verified', Value: 'true' },
      ...(name ? [{ Name: 'name', Value: name }] : []),
    ];
    const out = await client.send(
      new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: email,
        DesiredDeliveryMediums: ['EMAIL'],
        ...(resend ? { MessageAction: 'RESEND' as const } : { UserAttributes: attrs }),
      }),
    );
    return out.User;
  }

  const attr = (list: AttributeType[] | undefined, name: string) => list?.find((a) => a.Name === name)?.Value ?? '';

  return {
    async emailFor(sub) {
      const user = await get(sub);
      return attr(user?.UserAttributes, 'email') || undefined;
    },

    async findOrInvite(email, name) {
      const existing = await get(email);
      if (existing) {
        const invited = existing.UserStatus === 'FORCE_CHANGE_PASSWORD';
        if (invited) await create(email, undefined, true);
        return {
          sub: attr(existing.UserAttributes, 'sub'),
          email: attr(existing.UserAttributes, 'email') || email,
          name: attr(existing.UserAttributes, 'name'),
          invited,
        };
      }
      try {
        const user = await create(email, name, false);
        return { sub: attr(user?.Attributes, 'sub'), email, name: name ?? '', invited: true };
      } catch (err) {
        // Someone else added them a moment ago.
        if (!(err instanceof UsernameExistsException)) throw err;
        const raced = await get(email);
        if (!raced) throw err;
        return { sub: attr(raced.UserAttributes, 'sub'), email, name: attr(raced.UserAttributes, 'name'), invited: false };
      }
    },
  };
}
