<?php
/** Run the actual report SELECT against legacy and hourly rows, without a WordPress installation. */
function lctp_test_library_stats_query($sql, $prefix, $daily, $hourly, $freud_hourly = array()) {
    $db = new PDO('sqlite::memory:');
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->setAttribute(PDO::ATTR_STRINGIFY_FETCHES, true);
    $fixtures = array('lctp_library_api_daily' => $daily, 'lctp_library_api_hourly' => $hourly,
                      'fctp_library_api_hourly' => $freud_hourly);
    foreach ($fixtures as $name => $rows) {
        $table = $prefix . $name;
        $has_hour = $name !== 'lctp_library_api_daily';
        $db->exec("CREATE TABLE $table (request_date TEXT,status_code INTEGER,request_count INTEGER,last_called_at TEXT"
            . ($has_hour ? ',request_hour INTEGER)' : ')'));
        $values = ':request_date,:status_code,:request_count,:last_called_at' . ($has_hour ? ',:request_hour' : '');
        $insert = $db->prepare("INSERT INTO $table VALUES ($values)");
        foreach ($rows as $row) {
            $insert->execute($row);
        }
    }
    return $db->query($sql)->fetchAll(PDO::FETCH_ASSOC);
}
