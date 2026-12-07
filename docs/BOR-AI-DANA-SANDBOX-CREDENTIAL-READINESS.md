# DANA sandbox credentials — owner setup
No changes to deployed Worker. This candidate imports nonextractable merchant private key and official DANA sandbox verification public key, which is different from the merchant public key. Public key copied from official DANA Asymmetric SNAP / Open API documentation (reviewed 2026-12-07): https://dashboard.dana.id/api-docs-v2/guide/authentication/authentication-asymmetric and https://dashboard.dana.id/api-docs-v2/guide/authentication/authentication-open-api . Reverify current provider key before real UAT and rotate only after official notice. The public key is not a credential secret.
For isolated worker only, settings/Variables and Secrets (not Git, not chat):
- DANA_SANDBOX_ENVIRONMENT = sandbox
- DANA_SANDBOX_MERCHANT_ID = Merchant ID from DANA sandbox portal
- DANA_SANDBOX_CLIENT_ID = Client ID from portal (X-PARTNER-ID)
- DANA_SANDBOX_PRIVATE_KEY = merchant private key, PKCS#8 PEM or base64 DER, Secret
- DANA_SANDBOX_CHANNEL_ID = confirmed channel identifier (1-5 chars)
- DANA_SANDBOX_HOSTED_MCC = actual merchant category code from DANA (4 digits)
- DANA_SANDBOX_QRIS_STORE_ID = actual external shop/store identifier registered with DANA
Do not guess the last three or use test fixture values. Do not enter Client Secret solely for asymmetric Payment Gateway/QRIS signing; current contract does not use it. Other products/symmetric authentication may require it, out of scope. No production credentials, no DANA public key override, no custom API endpoint. Store sensitive values using Secret type. Do not add them to production worker, CI, logs, Git, or ChatGPT. The readiness report exposes only field names; internal config contains CryptoKey capabilities, must stay server-side. This is a configuration and crypto import proof, not actual merchant authorization or connectivity test. Do not install secrets on a public worker until its final runtime logging configuration and exact candidate are verified. Hosted D1, authorized sandbox tests, response compatibility, payment output, reversal, recovery and legal UAT remain required. Keep deployed worker fail-closed.
