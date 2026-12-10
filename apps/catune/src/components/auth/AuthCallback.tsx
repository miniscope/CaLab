import { communitySignInLink } from '@calab/community';
import { AuthCallback as SharedAuthCallback } from '@calab/community-ui';
import { user, authLoading } from '../../lib/community/index.ts';

/** The page a community sign-in link opens. */
export function AuthCallback() {
  return <SharedAuthCallback user={user} loading={authLoading} link={communitySignInLink} />;
}
