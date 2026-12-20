//! 画像の参照元と総画素数を先に確認し、一度に1枚だけ展開して破損を検査する。

use super::{
    AppError, Document, MAX_IMAGE_SIDE, MAX_PIXELS, data_uri, invalid, too_large, unsupported,
};
use image::{ImageError, ImageFormat, ImageReader, Limits};
use serde::Deserialize;
use std::{borrow::Cow, io::Cursor};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Image {
    uri: Option<String>,
    buffer_view: Option<usize>,
    mime_type: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Texture {
    source: usize,
    sampler: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Material {
    #[serde(default)]
    pbr_metallic_roughness: MetallicRoughness,
    normal_texture: Option<TextureRef>,
    occlusion_texture: Option<TextureRef>,
    emissive_texture: Option<TextureRef>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MetallicRoughness {
    base_color_texture: Option<TextureRef>,
    metallic_roughness_texture: Option<TextureRef>,
}

#[derive(Deserialize)]
struct TextureRef {
    index: usize,
}

fn check_references(doc: &Document) -> Result<(), AppError> {
    for texture in &doc.textures {
        if texture.source >= doc.images.len()
            || texture.sampler.is_some_and(|i| i >= doc.samplers.len())
        {
            return Err(invalid());
        }
    }
    for material in &doc.materials {
        let pbr = &material.pbr_metallic_roughness;
        let references = [
            &pbr.base_color_texture,
            &pbr.metallic_roughness_texture,
            &material.normal_texture,
            &material.occlusion_texture,
            &material.emissive_texture,
        ];
        if references
            .into_iter()
            .flatten()
            .any(|t| t.index >= doc.textures.len())
        {
            return Err(invalid());
        }
    }
    Ok(())
}

impl Image {
    fn embedded<'a>(&self, views: &[&'a [u8]]) -> Result<(ImageFormat, Cow<'a, [u8]>), AppError> {
        let (mime, data) = match (&self.uri, self.buffer_view) {
            (Some(uri), None) => {
                let (mime, data) = data_uri(uri, &["image/jpeg", "image/png"])?;
                if self.mime_type.as_ref().is_some_and(|s| s != &mime) {
                    return Err(invalid());
                }
                (mime, Cow::Owned(data))
            },
            (None, Some(index)) => {
                let mime = self.mime_type.clone().ok_or_else(invalid)?;
                (mime, Cow::Borrowed(*views.get(index).ok_or_else(invalid)?))
            },
            _ => return Err(invalid()),
        };
        let format = match mime.as_str() {
            "image/jpeg" => ImageFormat::Jpeg,
            "image/png" => ImageFormat::Png,
            _ => return Err(unsupported()),
        };
        if image::guess_format(&data).ok() != Some(format) {
            return Err(invalid());
        }
        Ok((format, data))
    }
}

fn image_error(error: ImageError) -> AppError {
    match error {
        ImageError::Limits(_) => too_large(),
        _ => invalid(),
    }
}

fn reader(data: &[u8], format: ImageFormat) -> ImageReader<Cursor<&[u8]>> {
    let mut reader = ImageReader::with_format(Cursor::new(data), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_SIDE);
    limits.max_image_height = Some(MAX_IMAGE_SIDE);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    reader
}

pub(super) fn validate(doc: &Document, views: &[&[u8]]) -> Result<(), AppError> {
    check_references(doc)?;
    let mut images = Vec::with_capacity(doc.images.len());
    let mut pixels = 0;
    for image in &doc.images {
        let (format, data) = image.embedded(views)?;
        let (w, h) = reader(&data, format)
            .into_dimensions()
            .map_err(image_error)?;
        pixels += u64::from(w) * u64::from(h);
        if w > MAX_IMAGE_SIDE || h > MAX_IMAGE_SIDE || pixels > MAX_PIXELS {
            return Err(too_large());
        }
        images.push((format, data));
    }
    for (format, data) in images {
        reader(&data, format).decode().map_err(image_error)?;
    }
    Ok(())
}
