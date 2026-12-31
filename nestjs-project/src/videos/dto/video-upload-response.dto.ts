import { ApiProperty } from '@nestjs/swagger';
import { VideoResponseDto } from './video-response.dto';

export class UploadPlanDto {
  @ApiProperty({
    example: 67108864,
    description: 'Size of every part in bytes, except the last one.',
  })
  part_size: number;

  @ApiProperty({ example: 160 })
  part_count: number;
}

export class CreateVideoResponseDto {
  @ApiProperty({ type: VideoResponseDto })
  video: VideoResponseDto;

  @ApiProperty({ type: UploadPlanDto })
  upload: UploadPlanDto;
}

export class UploadPartDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({ example: 67108864, description: 'Exact size of the part.' })
  size_bytes: number;
}

export class SignedUploadPartDto extends UploadPartDto {
  @ApiProperty({
    description: 'Send the bytes of the part here with PUT, without a token.',
  })
  url: string;
}

export class SignUploadPartsResponseDto {
  @ApiProperty({ type: [SignedUploadPartDto] })
  parts: SignedUploadPartDto[];

  @ApiProperty({ example: 3600, description: 'Validity of the URLs, seconds.' })
  expires_in: number;
}

export class UploadProgressResponseDto extends UploadPlanDto {
  @ApiProperty({ type: [UploadPartDto] })
  uploaded_parts: UploadPartDto[];
}
