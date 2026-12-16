-- Pulizia della copia del database per il WordPress dello sviluppatore (:8093).
-- Gira sulla copia appena importata, prima che il container WordPress parta.
-- {{prefisso}} è TABLE_PREFIX del .env del sito; lib/sito-agente.js lo sostituisce
-- prima di passare il file al client. Va eseguito senza --force: una tabella
-- che manca ferma la pulizia e la :8093 non parte.
-- Elenco ricavato dalla verifica 4 (12 nov 2026), vedi
-- docs/superpowers/specs/2026-11-12-ai-company-sviluppatore-verifiche.md.
-- Nei commenti niente apostrofi: un client che divide il file in modo ingenuo
-- li scambierebbe per stringhe aperte.

-- Utenti: restano gli ID (gli articoli hanno un autore), tutto il resto è finto.
-- Password vuota: nessuno può entrare nella bacheca della :8093.
UPDATE `{{prefisso}}users` SET
	user_login = CONCAT('utente', ID),
	user_pass = '',
	user_nicename = CONCAT('utente', ID),
	user_email = CONCAT('utente', ID, '@example.invalid'),
	user_url = '',
	user_registered = '2000-01-01 00:00:00',
	user_activation_key = '',
	user_status = 0,
	display_name = CONCAT('Utente ', ID);

-- Meta degli utenti: nomi, profili social, sessioni, token di Site Kit.
TRUNCATE TABLE `{{prefisso}}usermeta`;

-- Commenti e loro meta (email, IP, user agent degli autori).
TRUNCATE TABLE `{{prefisso}}comments`;
TRUNCATE TABLE `{{prefisso}}commentmeta`;
UPDATE `{{prefisso}}posts` SET comment_count = 0;

-- Richieste privacy (esporta o cancella i dati): la email sta nel titolo.
DELETE FROM `{{prefisso}}postmeta`
	WHERE post_id IN (SELECT ID FROM `{{prefisso}}posts` WHERE post_type = 'user_request');
DELETE FROM `{{prefisso}}posts` WHERE post_type = 'user_request';

-- Revisioni, bozze automatiche e modifiche del Personalizza mai pubblicate:
-- testi non pubblici che alle prove non servono. Prima i meta, poi i post.
DELETE FROM `{{prefisso}}postmeta`
	WHERE post_id IN (
		SELECT ID FROM `{{prefisso}}posts`
		WHERE post_type IN ('revision', 'customize_changeset') OR post_status = 'auto-draft'
	);
DELETE FROM `{{prefisso}}posts`
	WHERE post_type IN ('revision', 'customize_changeset') OR post_status = 'auto-draft';

-- Complianz: richieste «non vendere i miei dati» (nome, email, regione).
TRUNCATE TABLE `{{prefisso}}cmplz_dnsmpd`;

-- Fluent Forms: il plugin non è più installato, le tabelle sono rimaste (invii,
-- dettagli, statistiche con IP e città, log, destinatari delle notifiche).
-- Via tutte: nessuna pagina le usa.
DROP TABLE IF EXISTS
	`{{prefisso}}fluentform_submissions`,
	`{{prefisso}}fluentform_submission_meta`,
	`{{prefisso}}fluentform_entry_details`,
	`{{prefisso}}fluentform_form_analytics`,
	`{{prefisso}}fluentform_logs`,
	`{{prefisso}}fluentform_form_meta`,
	`{{prefisso}}fluentform_forms`,
	`{{prefisso}}ff_scheduled_actions`;

-- Opzioni con una email: indirizzi finti al posto di quelli veri.
UPDATE `{{prefisso}}options` SET option_value = 'admin@example.invalid'
	WHERE option_name IN ('admin_email', 'new_admin_email');
UPDATE `{{prefisso}}options` SET option_value = 'login@example.invalid'
	WHERE option_name = 'mailserver_login';
UPDATE `{{prefisso}}options` SET option_value = ''
	WHERE option_name = 'mailserver_pass';
UPDATE `{{prefisso}}options` SET option_value = 'mail.example.invalid'
	WHERE option_name = 'mailserver_url';
-- Widget classici: il tema a blocchi non li mostra; resta il valore vuoto di WordPress.
UPDATE `{{prefisso}}options` SET option_value = 'a:1:{s:12:"_multiwidget";i:1;}'
	WHERE option_name = 'widget_block';

-- Opzioni con chiavi, segreti, account o email che il sito di prova non usa.
DELETE FROM `{{prefisso}}options` WHERE option_name IN (
	'auto_core_update_notified',        -- email dell amministratore
	'blocksy_ext_mailchimp_credentials', -- chiave API di Mailchimp
	'cmplz_wsc_checks_webhook_secret',  -- segreto del webhook Complianz
	'cmplz_wsc_logs',
	'fs_accounts',                      -- Freemius: account, email, chiavi
	'fs_api_cache',
	'fs_gdpr',
	'googlesitekit_credentials',        -- OAuth di Site Kit
	'mcp_jwt_secret',                   -- segreto JWT del plugin MCP
	'mtnc-options',
	'recovery_keys',
	'theme_mods_blocksy',               -- tema non attivo, contiene una email
	'wpforms_settings'
);

-- Cache (transient): risposte di API esterne, posizione per gli eventi della bacheca.
DELETE FROM `{{prefisso}}options`
	WHERE option_name LIKE '\_transient\_%' OR option_name LIKE '\_site\_transient\_%';
