import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { VIDEO_CONTENT_TYPES, VIDEO_UPLOAD } from '../videos.constants';

const NO_CONTROL_CHARACTERS = /^\P{Cc}*$/u;

export class CreateVideoDto {
  /** Original file name, used for the default title and for downloads. */
  @IsString()
  @IsNotEmpty()
  @Matches(NO_CONTROL_CHARACTERS)
  @MaxLength(VIDEO_UPLOAD.MAX_FILENAME_LENGTH)
  filename: string;

  /** Content type of the file. */
  @IsIn(VIDEO_CONTENT_TYPES)
  content_type: string;

  /** Exact file size in bytes, up to 10GB. */
  @IsInt()
  @Min(1)
  @Max(VIDEO_UPLOAD.MAX_SIZE_BYTES)
  size_bytes: number;

  /** Defaults to the file name without its extension. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(NO_CONTROL_CHARACTERS)
  @MaxLength(VIDEO_UPLOAD.MAX_TITLE_LENGTH)
  title?: string;
}
