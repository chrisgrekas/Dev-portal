// Τα tests τρέχουν σε ΞΕΧΩΡΙΣΤΗ βάση (TEST_DATABASE_URL) ώστε να μη χαλάνε τα dev δεδομένα.
import 'dotenv/config';
if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL in .env to run tests');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
// Η σουίτα κάνει εκατοντάδες αιτήματα το λεπτό από την ίδια IP· το γενικό όριο ανεβαίνει.
// Το όριο του login μένει το πραγματικό (5/λεπτό) — το ελέγχει το security test.
process.env.THROTTLE_LIMIT = '100000';
delete process.env.LOGIN_THROTTLE_LIMIT;
delete process.env.CORS_ORIGIN;
