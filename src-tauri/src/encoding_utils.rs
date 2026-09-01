fn decode_oem_text(bytes: &[u8]) -> String {
    #[cfg(windows)]
    {
        extern "system" {
            fn GetOEMCP() -> u32;
        }
        let cp = unsafe { GetOEMCP() };
        match cp {
            936 => encoding_rs::GBK.decode(bytes).0.into_owned(),
            932 => encoding_rs::SHIFT_JIS.decode(bytes).0.into_owned(),
            949 => encoding_rs::EUC_KR.decode(bytes).0.into_owned(),
            950 => encoding_rs::BIG5.decode(bytes).0.into_owned(),
            1250 | 1252 | 1254 | 1257 => encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(),
            1251 => encoding_rs::WINDOWS_1251.decode(bytes).0.into_owned(),
            1253 => encoding_rs::ISO_8859_7.decode(bytes).0.into_owned(),
            1255 => encoding_rs::WINDOWS_1255.decode(bytes).0.into_owned(),
            1256 => encoding_rs::WINDOWS_1256.decode(bytes).0.into_owned(),
            1258 => encoding_rs::WINDOWS_1258.decode(bytes).0.into_owned(),
            _ => String::from_utf8_lossy(bytes).into_owned(),
        }
    }
    #[cfg(not(windows))]
    {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// Decodes console/CMD output: valid UTF-8 is used as-is, otherwise falls back
/// to the OEM code page (GBK etc.) so localized cmd errors are not lost.
pub(crate) fn decode_console_text(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => decode_oem_text(bytes),
    }
}

pub(crate) fn encode_text(text: &str, encoding: &str) -> Vec<u8> {
    match encoding {
        "gbk" => {
            let (cow, _, _) = encoding_rs::GBK.encode(text);
            cow.into_owned()
        }
        _ => text.as_bytes().to_vec(),
    }
}

pub(crate) fn parse_hex_string(s: &str) -> Result<Vec<u8>, String> {
    let s = s.trim();
    if s.is_empty() {
        return Ok(vec![]);
    }
    let hex_chars: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    if hex_chars.len() % 2 != 0 {
        return Err("Hex string must have even number of characters".into());
    }
    let bytes: Result<Vec<u8>, _> = (0..hex_chars.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex_chars[i..i + 2], 16))
        .collect();
    bytes.map_err(|e| format!("Invalid hex: {}", e))
}

/// Parses a device-manager style friendly name ending in "(COMx)".
/// Returns `(normalized_port_name, name_without_com_suffix)`, e.g.
/// "USB-Enhanced-SERIAL CH343 (COM14)" -> ("COM14", "USB-Enhanced-SERIAL CH343").
/// Port name key is normalized to uppercase "COM<digits>" so registry casing
/// never mismatches with the names serial2 enumerates.
fn parse_friendly_name(friendly: &str) -> Option<(String, String)> {
    let s = friendly.trim();
    let open = s.rfind('(')?;
    let inner = s[open + 1..].strip_suffix(')')?;
    let port = inner.trim();
    if port.len() < 4 {
        return None;
    }
    let (prefix, digits) = port.split_at(3);
    if !prefix.eq_ignore_ascii_case("com") || digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let clean = s[..open].trim_end();
    Some((format!("COM{}", digits), clean.to_string()))
}

/// Builds a `COMx -> FriendlyName` map via the Windows Setup API
/// (`SetupDiGetClassDevs` on GUID_DEVCLASS_PORTS, `DIGCF_PRESENT`), the same
/// source the device manager (and SSCOM) display. Only currently-present
/// devices are enumerated — a port number reused by different devices over
/// time never picks up a stale name (unlike a raw registry walk over
/// `HKLM\SYSTEM\CurrentControlSet\Enum`, where disconnected devices linger).
/// Covers USB serial chips (CH343/CH340K/CP210x/FTDI...) that the legacy
/// `Win32_SerialPort` WMI class misses. No external process; any failure
/// yields a (possibly empty) map, never an error.
#[cfg(windows)]
pub(crate) fn get_friendly_name_map() -> std::collections::HashMap<String, String> {
    use std::collections::HashMap;
    use winapi::shared::guiddef::GUID;
    use winapi::um::handleapi::INVALID_HANDLE_VALUE;
    use winapi::um::setupapi::{
        SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
        SetupDiGetDeviceRegistryPropertyW, DIGCF_PRESENT, SPDRP_DEVICEDESC, SPDRP_FRIENDLYNAME,
        SP_DEVINFO_DATA,
    };

    // GUID_DEVCLASS_PORTS {4d36e978-e325-11ce-bfc1-08002be10318}
    const GUID_DEVCLASS_PORTS: GUID = GUID {
        Data1: 0x4d36e978,
        Data2: 0xe325,
        Data3: 0x11ce,
        Data4: [0xbf, 0xc1, 0x08, 0x00, 0x2b, 0xe1, 0x03, 0x18],
    };

    let mut map = HashMap::new();
    unsafe {
        let h = SetupDiGetClassDevsW(
            &GUID_DEVCLASS_PORTS,
            std::ptr::null(),
            std::ptr::null_mut(),
            DIGCF_PRESENT,
        );
        if h.is_null() || h == INVALID_HANDLE_VALUE {
            return map;
        }

        let mut index: u32 = 0;
        loop {
            let mut info: SP_DEVINFO_DATA = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<SP_DEVINFO_DATA>() as u32;
            if SetupDiEnumDeviceInfo(h, index, &mut info) == 0 {
                break;
            }
            index += 1;

            // FriendlyName is what the device manager shows; some drivers only
            // provide DeviceDesc (usually without a COM suffix — then parsing
            // fails and the port falls back to the wmic/port-name chain).
            for prop in [SPDRP_FRIENDLYNAME, SPDRP_DEVICEDESC] {
                let mut buf = [0u16; 256];
                // winapi declares the buffer as *mut u8; sizes are in bytes.
                // The return value is a BOOL, the actual byte count comes back
                // through the RequiredSize out-param (includes the UTF-16 NUL).
                let mut required: u32 = 0;
                let ok = SetupDiGetDeviceRegistryPropertyW(
                    h,
                    &mut info,
                    prop,
                    std::ptr::null_mut(),
                    buf.as_mut_ptr() as *mut u8,
                    (buf.len() * 2) as u32,
                    &mut required,
                );
                if ok == 0 {
                    continue;
                }
                let end = ((required as usize) / 2).saturating_sub(1).min(buf.len());
                let text = String::from_utf16_lossy(&buf[..end]);
                if let Some((port, _)) = parse_friendly_name(text.trim()) {
                    map.entry(port).or_insert_with(|| text.trim().to_string());
                    break;
                }
            }
        }
        SetupDiDestroyDeviceInfoList(h);
    }
    map
}

#[cfg(not(windows))]
pub(crate) fn get_friendly_name_map() -> std::collections::HashMap<String, String> {
    std::collections::HashMap::new()
}

pub(crate) fn get_port_description(name: &str) -> Option<String> {
    let mut cmd = std::process::Command::new("wmic");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW：wmic 只是查数据，不该闪出控制台窗口。
        cmd.creation_flags(0x08000000);
    }
    let output = cmd
        .args([
            "path", "Win32_SerialPort",
            "where", &format!("DeviceID='{}'", name),
            "get", "Name", "/format:value",
        ])
        .output()
        .ok()?;
    let text = decode_oem_text(&output.stdout);
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(value) = line.strip_prefix("Name=") {
            let value: String = value.chars().filter(|c| !c.is_control()).collect();
            let value = value.trim().trim_matches('"');
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

#[tauri::command]
pub async fn decode_bytes(bytes: Vec<u8>, encoding: String) -> Result<String, String> {
    match encoding.as_str() {
        "gbk" => {
            let (cow, _, _) = encoding_rs::GBK.decode(&bytes);
            Ok(cow.into_owned())
        }
        _ => Ok(String::from_utf8_lossy(&bytes).into_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gbk_encode_known_bytes() {
        assert_eq!(encode_text("中文", "gbk"), vec![0xD6, 0xD0, 0xCE, 0xC4]);
        assert_eq!(encode_text("abc", "gbk"), b"abc".to_vec());
    }

    #[test]
    fn gbk_decode_roundtrip() {
        let bytes = encode_text("串口调试", "gbk");
        let (decoded, _, _) = encoding_rs::GBK.decode(&bytes);
        assert_eq!(decoded, "串口调试");
    }

    #[test]
    fn parse_hex_strips_whitespace() {
        assert_eq!(parse_hex_string("01 0A ff").unwrap(), vec![0x01, 0x0A, 0xFF]);
        let empty: Vec<u8> = Vec::new();
        assert_eq!(parse_hex_string("").unwrap(), empty);
    }

    #[test]
    fn parse_hex_rejects_odd_length() {
        assert!(parse_hex_string("0A1").is_err());
        assert!(parse_hex_string("zz").is_err());
    }

    #[test]
    fn parse_friendly_name_extracts_port_and_clean_name() {
        let (port, clean) = parse_friendly_name("USB-Enhanced-SERIAL CH343 (COM14)").unwrap();
        assert_eq!(port, "COM14");
        assert_eq!(clean, "USB-Enhanced-SERIAL CH343");

        let (port, clean) = parse_friendly_name("USB-SERIAL CH340K (COM15)").unwrap();
        assert_eq!(port, "COM15");
        assert_eq!(clean, "USB-SERIAL CH340K");

        let (port, clean) = parse_friendly_name("Communications Port (COM1)").unwrap();
        assert_eq!(port, "COM1");
        assert_eq!(clean, "Communications Port");

        let (port, _) = parse_friendly_name("  USB 串口 (com3) ").unwrap();
        assert_eq!(port, "COM3");
    }

    #[test]
    fn parse_friendly_name_rejects_non_port_names() {
        // 无 (COMx) 后缀
        assert!(parse_friendly_name("COM10").is_none());
        // COM 后无数字
        assert!(parse_friendly_name("Foo (COM)").is_none());
        // COM 后非数字
        assert!(parse_friendly_name("Foo (COMx)").is_none());
        // (COMx) 不在结尾
        assert!(parse_friendly_name("Foo (COM3) extra").is_none());
        // 括号内容非端口
        assert!(parse_friendly_name("Foo (bar)").is_none());
        // 多位端口号仍有效
        assert_eq!(parse_friendly_name("X (COM256)").unwrap().0, "COM256");
    }
}
