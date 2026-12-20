//! Niantic SPZ のヘッダーと圧縮ストリームを、点群をメモリに保持せず検証する。
//! https://github.com/nianticlabs/spz/blob/main/src/cc/load-spz.cc

use crate::error::AppError;
use flate2::bufread::GzDecoder;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;
use zstd::stream::read::Decoder;

const MAX_POINTS: u64 = 5_000_000;
const MAX_DECODED_BYTES: u64 = 256 * 1024 * 1024;
const ZSTD_WINDOW_LOG_MAX: u32 = 25; // 32 MiB
const FLAG_ANTIALIASED: u8 = 1;
const FLAG_EXTENSIONS: u8 = 2;

fn corrupt() -> AppError {
    AppError::Validation("SPZのデータが破損しているか、形式が正しくありません。".into())
}

fn unsupported() -> AppError {
    AppError::Validation("未対応のSPZ形式です。gzip版v2・v3またはNGSP版v4をご利用ください。".into())
}

fn too_large() -> AppError {
    AppError::PayloadTooLarge("SPZは500万点以下、展開後256 MiB以下にしてください。".into())
}

fn read_bytes<const N: usize>(input: &mut impl Read) -> Result<[u8; N], AppError> {
    let mut bytes = [0; N];
    input.read_exact(&mut bytes).map_err(|_| corrupt())?;
    Ok(bytes)
}

fn discard_exact(input: &mut impl Read, length: u64) -> Result<(), AppError> {
    let copied = io::copy(&mut input.take(length), &mut io::sink()).map_err(|_| corrupt())?;
    if copied != length {
        return Err(corrupt());
    }
    Ok(())
}

// 予定した長さの次の1バイトまで読む。CRC等の検証を完了させ、過剰展開も検出する。
fn require_end(input: &mut impl Read) -> Result<(), AppError> {
    if input.read(&mut [0]).map_err(|_| corrupt())? != 0 {
        return Err(corrupt());
    }
    Ok(())
}

struct Layout {
    attributes: [u64; 6],
    has_extensions: bool,
}

impl Layout {
    fn parse(header: [u8; 16], gzip: bool, file_size: u64) -> Result<Self, AppError> {
        if &header[..4] != b"NGSP" {
            return Err(corrupt());
        }
        let version = u32::from_le_bytes(header[4..8].try_into().unwrap());
        if !matches!((gzip, version), (true, 2 | 3) | (false, 4)) {
            return Err(unsupported());
        }
        let points = u64::from(u32::from_le_bytes(header[8..12].try_into().unwrap()));
        let degree = usize::from(header[12]);
        let flags = header[14];
        if degree > 4 || flags & !(FLAG_ANTIALIASED | FLAG_EXTENSIONS) != 0 {
            return Err(unsupported());
        }
        // 符号付き24ビット固定小数点の座標。最終バイトは旧形式で予約、v4でストリーム数。
        let streams = if degree == 0 { 5 } else { 6 };
        if points == 0 || header[13] > 23 || header[15] != if gzip { 0 } else { streams } {
            return Err(corrupt());
        }
        // 位置・不透明度・色・スケール・回転・SH の順。v3から回転が4バイトになる。
        let rotation = if version == 2 { 3 } else { 4 };
        let sh = [0u64, 9, 24, 45, 72][degree];
        let attributes = [9, 1, 3, 3, rotation, sh].map(|bytes| points * bytes);
        if points > MAX_POINTS || attributes.iter().sum::<u64>() > MAX_DECODED_BYTES {
            return Err(too_large());
        }
        // ブラウザの事前検査と同じ圧縮率の確認。位置だけでも1点9バイト必要。
        if attributes[0] > file_size.saturating_mul(1024) {
            return Err(corrupt());
        }
        Ok(Self {
            attributes,
            has_extensions: flags & FLAG_EXTENSIONS != 0,
        })
    }
}

// ベンダー拡張の型・バイト長・値（ILV）の境界だけを確認し、値の解釈は行わない。
fn check_extensions(input: impl Read, mut budget: u64) -> Result<(), AppError> {
    let mut records = BufReader::new(input);
    loop {
        let record = read_bytes::<8>(&mut records)?;
        let len = u64::from(u32::from_le_bytes(record[4..].try_into().unwrap()));
        budget = budget.checked_sub(8 + len).ok_or_else(too_large)?;
        discard_exact(&mut records, len)?;
        if records.fill_buf().map_err(|_| corrupt())?.is_empty() {
            return Ok(());
        }
    }
}

fn check_gzip(input: &mut impl BufRead, file_size: u64) -> Result<(), AppError> {
    // ビューアと同様に、圧縮ファイルの先頭8 KiBでヘッダーが読めることも確認する。
    let mut gzip = GzDecoder::new(input.take(8192));
    let layout = Layout::parse(read_bytes(&mut gzip)?, true, file_size)?;
    gzip.get_mut().set_limit(file_size);
    let attributes: u64 = layout.attributes.iter().sum();
    let budget = MAX_DECODED_BYTES
        .checked_sub(16 + attributes)
        .ok_or_else(too_large)?;
    discard_exact(&mut gzip, attributes)?;
    if layout.has_extensions {
        check_extensions(&mut gzip, budget)?;
    }
    require_end(&mut gzip)?;
    // 単一gzipメンバーのみ。gzipの終端後の追加データも拒否する。
    require_end(gzip.into_inner().into_inner())
}

fn check_ngsp(input: &mut impl BufRead, file_size: u64) -> Result<(), AppError> {
    let layout = Layout::parse(read_bytes(input)?, false, file_size)?;
    let rest = read_bytes::<16>(input)?;
    let toc = u64::from(u32::from_le_bytes(rest[..4].try_into().unwrap()));
    let count = if layout.attributes[5] == 0 { 5 } else { 6 };
    let data_start = toc + count as u64 * 16;
    if rest[4..] != [0; 12]
        || toc < 32
        || data_start > file_size
        || layout.has_extensions != (toc > 32)
    {
        return Err(corrupt());
    }
    let budget = MAX_DECODED_BYTES
        .checked_sub(32 + count as u64 * 16 + layout.attributes.iter().sum::<u64>())
        .ok_or_else(too_large)?;
    if layout.has_extensions {
        check_extensions(input.by_ref().take(toc - 32), budget)?;
    }

    // 各TOCエントリには圧縮長・展開長がu64で並ぶ。加算によるオーバーフローを避ける。
    let mut remaining = file_size - data_start;
    let mut sizes = [0; 6];
    for (i, size) in sizes[..count].iter_mut().enumerate() {
        *size = u64::from_le_bytes(read_bytes(input)?);
        let decoded = u64::from_le_bytes(read_bytes(input)?);
        if *size == 0 || decoded != layout.attributes[i] {
            return Err(corrupt());
        }
        remaining = remaining.checked_sub(*size).ok_or_else(corrupt)?;
    }
    if remaining != 0 {
        return Err(corrupt());
    }

    for (i, &size) in sizes[..count].iter().enumerate() {
        // TakeをBufReadとして渡し、先読みが次の属性の圧縮データを消費しないようにする。
        let mut decoder = Decoder::with_buffer(input.by_ref().take(size))
            .map_err(|_| AppError::InternalServerError)?
            .single_frame();
        decoder
            .window_log_max(ZSTD_WINDOW_LOG_MAX)
            .map_err(|_| AppError::InternalServerError)?;
        discard_exact(&mut decoder, layout.attributes[i])?;
        require_end(&mut decoder)?;
        if decoder.finish().limit() != 0 {
            // 最終属性に追加フレームを持つ拡張は、内部の展開量を保証できないため非対応。
            if layout.has_extensions && i + 1 == count {
                return Err(unsupported());
            }
            return Err(corrupt());
        }
    }
    require_end(input)
}

pub(crate) fn validate_spz(path: &Path) -> Result<(), AppError> {
    let file = File::open(path).map_err(|_| AppError::InternalServerError)?;
    let file_size = file
        .metadata()
        .map_err(|_| AppError::InternalServerError)?
        .len();
    let mut input = BufReader::new(file);
    let magic = input
        .fill_buf()
        .map_err(|_| AppError::InternalServerError)?;
    if magic.starts_with(&[0x1f, 0x8b]) {
        check_gzip(&mut input, file_size)
    } else if magic.starts_with(b"NGSP") {
        check_ngsp(&mut input, file_size)
    } else {
        Err(corrupt())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::Write;

    // 2点、座標の小数部12ビット、アンチエイリアス有効。
    fn header(version: u8, degree: u8) -> Vec<u8> {
        vec![
            78, 71, 83, 80, version, 0, 0, 0, 2, 0, 0, 0, degree, 12, 1, 0,
        ]
    }

    fn gzip(bytes: &[u8]) -> Vec<u8> {
        let mut writer = GzEncoder::new(Vec::new(), Compression::fast());
        writer.write_all(bytes).unwrap();
        writer.finish().unwrap()
    }

    fn zstd_frame(bytes: usize) -> Vec<u8> {
        zstd::bulk::compress(&vec![0; bytes], 1).unwrap()
    }

    fn ngsp(sh_frame: &[u8], extensions: &[u8]) -> Vec<u8> {
        let mut data = header(4, 3);
        data[15] = 6;
        data.extend_from_slice(&(32u32 + extensions.len() as u32).to_le_bytes());
        data.resize(32, 0);
        if !extensions.is_empty() {
            data[14] |= FLAG_EXTENSIONS;
            data.extend_from_slice(extensions);
        }
        let mut payload = Vec::new();
        for size in [18, 2, 6, 6, 8, 90] {
            let frame = if size == 90 {
                sh_frame.to_vec()
            } else {
                zstd_frame(size)
            };
            data.extend_from_slice(&(frame.len() as u64).to_le_bytes());
            data.extend_from_slice(&(size as u64).to_le_bytes());
            payload.extend_from_slice(&frame);
        }
        data.extend_from_slice(&payload);
        data
    }

    fn check(bytes: &[u8]) -> Result<(), AppError> {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(bytes).unwrap();
        validate_spz(file.path())
    }

    #[test]
    fn gzip_requires_exact_attribute_lengths_for_each_version_and_sh_degree() {
        for (version, base) in [(2, 19), (3, 20)] {
            for (degree, sh) in [0, 9, 24, 45, 72].into_iter().enumerate() {
                let mut data = header(version, degree as u8);
                data.resize(16 + 2 * (base + sh), 0);
                check(&gzip(&data)).unwrap();
                data.push(0);
                assert!(check(&gzip(&data)).is_err());
            }
        }
    }

    #[test]
    fn gzip_checks_crc_footer_and_rejects_trailing_members() {
        let mut data = header(2, 0);
        data.resize(16 + 2 * 19, 0);
        let mut compressed = gzip(&data);
        let footer = compressed.len() - 8;
        assert!(check(&compressed[..footer]).is_err());
        compressed[footer] ^= 1;
        assert!(check(&compressed).is_err());
        compressed[footer] ^= 1;
        compressed.extend_from_slice(&gzip(&[]));
        assert!(check(&compressed).is_err());
    }

    #[test]
    fn invalid_and_unsupported_headers_are_distinct_from_size_limits() {
        for version in [1, 4, 5] {
            let err = check(&gzip(&header(version, 0))).unwrap_err();
            assert!(matches!(err, AppError::Validation(s) if s.contains("未対応")));
        }
        for (offset, value) in [(8, 0), (12, 5), (13, 255), (14, 4), (15, 1)] {
            let mut data = header(3, 0);
            data[offset] = value;
            data.resize(16 + 2 * 20, 0);
            assert!(matches!(check(&gzip(&data)), Err(AppError::Validation(_))));
        }
        for (points, degree) in [(5_000_001u32, 0), (3_000_000, 4), (u32::MAX, 0)] {
            let mut data = header(3, degree);
            data[8..12].copy_from_slice(&points.to_le_bytes());
            assert!(matches!(
                check(&gzip(&data)),
                Err(AppError::PayloadTooLarge(_))
            ));
        }
    }

    #[test]
    fn v4_validates_header_toc_and_compressed_boundaries() {
        let data = ngsp(&zstd_frame(90), &[]);
        check(&data).unwrap();
        for (index, value) in [(4, 3), (15, 5), (16, 31), (20, 1), (40, 17), (128, 0)] {
            let mut bad = data.clone();
            bad[index] = value;
            assert!(check(&bad).is_err(), "オフセット {index}");
        }
        let mut overflow = data.clone();
        overflow[32..40].copy_from_slice(&u64::MAX.to_le_bytes());
        assert!(check(&overflow).is_err());
        assert!(check(&data[..data.len() - 1]).is_err());
        assert!(check(&[data, vec![0]].concat()).is_err());
    }

    #[test]
    fn v4_requires_one_complete_frame_per_attribute_even_if_toc_matches() {
        let mut truncated = zstd_frame(90);
        truncated.pop();
        let extra = [zstd_frame(90), zstd_frame(0)].concat();
        for frame in [zstd_frame(89), zstd_frame(91), truncated, extra] {
            assert!(check(&ngsp(&frame, &[])).is_err());
        }
    }

    #[test]
    fn extensions_must_be_complete_and_stay_in_their_own_zone() {
        let record = [3, 0, 0xbe, 0xad, 4, 0, 0, 0, 1, 0, 0, 0];
        let mut data = header(3, 0);
        data[14] |= FLAG_EXTENSIONS;
        data.resize(16 + 2 * 20, 0);
        data.extend_from_slice(&record);
        check(&gzip(&data)).unwrap();
        data.pop();
        assert!(check(&gzip(&data)).is_err());
        check(&ngsp(&zstd_frame(90), &record)).unwrap();
        assert!(check(&ngsp(&zstd_frame(90), &record[..11])).is_err());
        let extra = [zstd_frame(90), zstd_frame(0)].concat();
        assert!(check(&ngsp(&extra, &record)).is_err());
    }
}
