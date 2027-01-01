<?php
/** Standalone endpoint contract tests; no WordPress installation required. */
define('ABSPATH', sys_get_temp_dir() . '/lctp-wp-test-' . bin2hex(random_bytes(5)) . '/');
class WP_Error {
    public $code;
    public $message;
    public $data;
    public function __construct($code, $message, $data = array()) {
        $this->code = $code;
        $this->message = $message;
        $this->data = $data;
    }
    public function get_error_code() { return $this->code; }
    public function get_error_message() { return $this->message; }
}
class WP_REST_Response {
    public $data;
    public $status;
    public $headers;
    public function __construct($data = null, $status = 200, $headers = array()) {
        $this->data = $data;
        $this->status = $status;
        $this->headers = $headers;
    }
}
class TestRequest {
    private $etag;
    private $params;
    public function __construct($etag = '', $params = array()) { $this->etag = $etag; $this->params = $params; }
    public function get_param($name) { return $this->params[$name] ?? null; }
    public function get_header($name) { return strtolower($name) === 'if-none-match' ? $this->etag : ''; }
}
$routes = array();
function add_action($hook, $callback) { $callback(); }
function register_rest_route($namespace, $path, $definition) { $GLOBALS['routes'][$namespace . $path] = $definition; }
function home_url($path = '') { return 'https://example.org' . $path; }
function rest_url($path = '') { return home_url('/wp-json/' . $path); }
function wp_json_encode($value) { return json_encode($value); }
function wp_parse_url($url) { return parse_url($url); }
function is_wp_error($value) { return $value instanceof WP_Error; }
function check($condition, $message) { if (!$condition) { throw new RuntimeException($message); } }
mkdir(ABSPATH, 0755, true);
copy(dirname(__DIR__) . '/wordpress/lctp-library-sync.php', ABSPATH . 'lctp-library-sync.php');
require ABSPATH . 'lctp-library-sync.php';

$root = ABSPATH . 'lctp-library';
$version = '20261109T120000Z-12345678';
$base = 'https://example.org/lctp-library/releases/';
$release = $root . '/releases/' . $version;
mkdir($release, 0755, true);
file_put_contents($release . '/manifest.json', '{"schema_version":1}');
file_put_contents($release . '/project.zip', 'zip-fixture');
$valid = array(
    'schema_version' => 1,
    'version' => $version,
    'source_revision' => str_repeat('a', 40),
    'published_at' => '2026-11-09T12:00:00Z',
    'manifest_url' => $base . $version . '/manifest.json',
    'manifest_sha256' => hash_file('sha256', $release . '/manifest.json'),
    'archive_url' => $base . $version . '/project.zip',
    'archive_sha256' => hash_file('sha256', $release . '/project.zip'),
    'archive_size' => strlen('zip-fixture'),
    'file_count' => 1,
);
$write = function ($value) use ($root) { file_put_contents($root . '/latest.json', json_encode($value)); };
try {
    $write($valid);
    $loaded = lctp_library_sync_read_release($root, $base);
    check(!is_wp_error($loaded), 'Expected a valid published snapshot to be available, got 503.');
    check($loaded === $valid, 'Metadata must preserve the public protocol fields.');
    $response = lctp_library_sync_response(new TestRequest());
    check($response instanceof WP_REST_Response && $response->status === 200, 'GET returns HTTP 200.');
    check(strpos($response->headers['Cache-Control'], 'no-cache') !== false, 'Latest metadata requires revalidation.');
    $etag = $response->headers['ETag'];
    check($response->data === $valid, 'GET returns the current metadata.');
    foreach (array($etag, 'W/' . $etag, '"other", ' . $etag, '*') as $condition) {
        $cached = lctp_library_sync_response(new TestRequest($condition));
        check($cached->status === 304 && $cached->data === null, 'Matching ETag returns an empty 304.');
        check($cached->headers['ETag'] === $etag, '304 retains the current ETag.');
    }
    check(lctp_library_sync_response(new TestRequest('"old"'))->status === 200, 'Stale ETag returns fresh metadata.');
    check(array_keys($routes) === array('lctp/v1/lacanseminar', 'lctp/v1/freud', 'lctp/v1/catalog', 'lctp/v1/project', 'lctp/v1/project/update-required'), 'Only intended routes are registered.');
    foreach ($routes as $route) {
        check($route['methods'] === 'GET' && $route['permission_callback'] === '__return_true', 'Public endpoint only supports reads.');
    }
    $freud = $routes['lctp/v1/freud']['callback'];
    check($freud(new TestRequest())->status === 503, 'Freud cannot silently fall back to Lacan.');
    $second = ABSPATH . 'fctp-library';
    $second_release = $second . '/releases/' . $version;
    mkdir($second_release, 0755, true);
    foreach (array('manifest.json', 'project.zip') as $name) copy($release . '/' . $name, $second_release . '/' . $name);
    file_put_contents($second . '/latest.json', json_encode($valid));
    check($freud(new TestRequest())->status === 503, 'Reject cross-library URLs even if the files exist.');
    $another = $valid;
    foreach (array('manifest_url', 'archive_url') as $name) $another[$name] = str_replace('/lctp-library/', '/fctp-library/', $valid[$name]);
    file_put_contents($second . '/latest.json', json_encode($another));
    $response = $freud(new TestRequest($etag));
    check($response->status === 200 && $response->data === $another, 'Read the Freud release with its own ETag.');
    check($freud(new TestRequest($response->headers['ETag']))->status === 304, 'Freud also supports revalidation.');
    check($routes['lctp/v1/lacanseminar']['callback'](new TestRequest())->data === $valid, 'Lacan is served on its new endpoint.');
    $legacy = $routes['lctp/v1/project']['callback'];
    $notice = $legacy(new TestRequest($etag));
    check($notice->status === 200 && $notice->headers['Cache-Control'] === 'no-store', 'Old clients must receive the upgrade notice even with a cached ETag.');
    check($notice->data['code'] === 'lctp_plugin_update_required' && !isset($notice->data['archive_url']), 'The retired endpoint does not offer a download.');
    check(strpos($notice->data['message'], 'Obsidian 插件 Lacan Translation Helper') !== false
        && strpos($notice->data['message'], '更新至最新版') !== false, 'Identify the plugin and tell readers to update.');
    $upgrade = $routes['lctp/v1/project/update-required']['callback'](new TestRequest());
    check($notice->data['manifest_url'] === rest_url('lctp/v1/project/update-required'), 'The notice is served from the same origin.');
    check($upgrade->status === 200 && $upgrade->headers['Cache-Control'] === 'no-store'
        && hash('sha256', wp_json_encode($upgrade->data)) === $notice->data['manifest_sha256'], 'Old clients verify the exact response bytes.');
    check($upgrade->data['version'] === $notice->data['version'] && $notice->data['file_count'] === 1
        && $upgrade->data['files'] === array(array('path' => $notice->data['message'])), 'A single message outside the allowed roots cannot be downloaded.');
    $flag = ABSPATH . 'lctp-project-transition.flag';
    touch($flag);
    check($legacy(new TestRequest())->data === $valid && $legacy(new TestRequest($etag))->status === 304, 'Staged rollout retains old client sync and conditional GET.');
    check($legacy(new TestRequest('', array('upgrade' => 'preview')))->data === $notice->data, 'Operators can verify the upgrade notice before cutover.');
    unlink($flag);
    check($legacy(new TestRequest())->data === $notice->data, 'Removing the transition flag retires the endpoint.');

    $catalog_path = ABSPATH . 'lctp-catalog.json';
    $catalog = $routes['lctp/v1/catalog']['callback'];
    foreach (array(null, '{', '{}', '{"schema_version":1,"projects":[]}', '{"schema_version":2,"projects":[{}]}',
        '{"schema_version":1,"projects":[{}],"relations":{}}', str_repeat(' ', 4194305)) as $bad) {
        if ($bad !== null) { file_put_contents($catalog_path, $bad); }
        $failed = $catalog(new TestRequest());
        check($failed->status === 503 && $failed->headers['Cache-Control'] === 'no-store', 'Missing or invalid catalogs fail closed.');
    }
    foreach (array('lacan', 'freud') as $id) {
        $data = array('schema_version' => 1, 'projects' => array(array('id' => $id, 'metadata' => (object) array())), 'relations' => array());
        file_put_contents($catalog_path, json_encode($data));
        $response = $catalog(new TestRequest('*'));
        check($response->status === 200 && json_encode($response->data) === json_encode($data)
            && $response->headers['Cache-Control'] === 'no-store', 'Read the current catalog on each request and preserve metadata objects.');
    }
    unlink($catalog_path);
    symlink($root . '/latest.json', $catalog_path);
    check($catalog(new TestRequest())->status === 503, 'The configuration must not follow a symlink.');
    unlink($catalog_path);
    $invalid = array(
        array('schema_version', '1'), array('schema_version', 2), array('version', '../private'),
        array('version', 'bad/version'), array('version', str_repeat('v', 81)), array('source_revision', 'not-a-revision'),
        array('published_at', 'yesterday'), array('published_at', '2026-02-30T12:00:00Z'),
        array('manifest_sha256', 'bad'), array('archive_sha256', 'bad'),
        array('archive_size', -1), array('archive_size', true), array('archive_size', 268435457), array('file_count', '1'), array('file_count', 25001),
        array('manifest_url', 'https://evil.example/manifest.json'),
        array('manifest_url', $base . $version . '/../secret'),
        array('archive_url', 'http://example.org/lctp-library/releases/' . $version . '/project.zip'),
        array('archive_url', $base . $version . '/project.zip?redirect=evil'),
    );
    foreach ($invalid as $change) {
        $value = $valid;
        $value[$change[0]] = $change[1];
        $write($value);
        $error = lctp_library_sync_read_release($root, $base);
        check(is_wp_error($error) && $error->data['status'] === 503, 'Invalid ' . $change[0] . ' must fail closed.');
        check(strpos($error->message, $root) === false, 'Errors must not disclose local paths.');
    }
    $write($valid + array('internal_path' => '/private/data'));
    check(lctp_library_sync_read_release($root, $base) === $valid, 'Unknown metadata cannot leak to clients.');
    file_put_contents($root . '/latest.json', '{broken');
    check(is_wp_error(lctp_library_sync_read_release($root, $base)), 'Malformed JSON is unavailable.');
    $write($valid);
    unlink($release . '/manifest.json');
    check(is_wp_error(lctp_library_sync_read_release($root, $base)), 'Incomplete publication is unavailable.');
    unlink($root . '/latest.json');
    check(is_wp_error(lctp_library_sync_read_release($root, $base)), 'Missing release is unavailable.');
    $error_response = lctp_library_sync_response(new TestRequest());
    check($error_response->status === 503 && $error_response->headers['Cache-Control'] === 'no-store', 'Unavailable releases must not be cached.');
    check($error_response->data['code'] === 'lctp_library_unavailable', 'Unavailable releases return a stable error code.');
    echo "WordPress library endpoint contract tests passed.\n";
} finally {
    foreach (array($release . '/manifest.json', $release . '/project.zip', $root . '/latest.json') as $path) {
        if (file_exists($path)) { unlink($path); }
    }
    rmdir($release);
    rmdir($root . '/releases');
    rmdir($root);
    if (isset($second_release)) {
        unlink($second_release . '/manifest.json');
        unlink($second_release . '/project.zip');
        unlink($second . '/latest.json');
        rmdir($second_release);
        rmdir($second . '/releases');
        rmdir($second);
    }
    foreach (array('lctp-library-sync.php', 'lctp-catalog.json', 'lctp-project-transition.flag') as $name) {
        if (is_file(ABSPATH . $name) || is_link(ABSPATH . $name)) { unlink(ABSPATH . $name); }
    }
    rmdir(ABSPATH);
}
