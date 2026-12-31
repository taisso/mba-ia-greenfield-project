import { SetMetadata } from '@nestjs/common';

export const IS_OPTIONAL_AUTH_KEY = 'isOptionalAuth';

/**
 * Allows anonymous requests, but identifies the user when a token is sent.
 * A token that is present must be valid, so an expired session gets a 401
 * instead of silently losing access to the user's own resources.
 */
export const OptionalAuth = () => SetMetadata(IS_OPTIONAL_AUTH_KEY, true);
