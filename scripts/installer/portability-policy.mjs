// What `rer export` writes and `rer import` restores for a local installation.
// Migration 0013 seeds larder_meta in every migrated database, including the
// empty one `rer reset` leaves, so restore replaces that row instead of
// refusing the destination as not empty.
function revokePendingConfirmation(table, row) {
 if (table === 'oa_tokens' && row.consumed_at === null && row.revoked_at === null) return { ...row, revoked_at: 0 };
 return row;
}

export default {
 includeTables: ['oa_operators','oa_bootstrap','oa_external_identities','oa_invitation_cancellations','oa_tokens','oa_auth_settings','oa_auth_audit','oa_domain_rules','oa_logout_events','oc_owner_claims','oc_idp_grants'],
 // The first-run receipt can be recreated from the retained company profile.
 excludeTables: ['rer_dependency_keys','rer_dependency_pending','rer_dependency_codes','rer_first_run'],
 // A source-issued link cannot be redeemed in a restored installation.
 exportRow: revokePendingConfirmation,
 importSafety: { oa_tokens: { revoked_at: [0] } },
 importRow: revokePendingConfirmation,
 replaceableTables: ['larder_meta'],
 product: 'runeditrun/foundation',
 requiredConfiguration: ['OWNER_EMAIL', 'SESSION_SECRET', 'INSTALLATION_KEY', 'SETUP_TOKEN', 'AUTH_ORIGIN', 'MAIL_PROVIDER', 'MAIL_FROM'],
};
