using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Pol33.Persistence.Entities;

namespace Pol33.Persistence.Configuration;

internal sealed class RateLimitBucketSnapshotEntityConfiguration : IEntityTypeConfiguration<RateLimitBucketSnapshotEntity>
{
    public void Configure(EntityTypeBuilder<RateLimitBucketSnapshotEntity> builder)
    {
        builder.ToTable("rate_limit_bucket_snapshots");

        builder.HasKey(b => b.PartitionKey);

        builder.Property(b => b.PartitionKey)
            .HasMaxLength(512);
    }
}
