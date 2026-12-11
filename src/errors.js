'use strict';

/**
 * An error caused by the caller's input or the server's settings, safe to show
 * to the user as is. REST returns it as a 400; MCP tools return it as a tool error.
 */
class UserError extends Error {}

module.exports = { UserError };
