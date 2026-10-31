using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Pol33.Persistence.Entities;

namespace Pol33.Persistence.Configuration;

internal sealed class ApiKeySecretTargetEntityConfiguration : IEntityTypeConfiguration<ApiKeySecretTargetEntity>
{
    public void Configure(EntityTypeBuilder<ApiKeySecretTargetEntity> builder)
    {
        builder.ToTable("api_key_secret_targets");

        builder.HasKey(t => t.ApiKeyId);

        builder.Property(t => t.ProjectId).HasMaxLength(128);
        builder.Property(t => t.Environment).HasMaxLength(64);
        builder.Property(t => t.SecretPath).HasMaxLength(256).IsRequired();
        builder.Property(t => t.SecretName).HasMaxLength(256).IsRequired();
        builder.Property(t => t.LastPushedKeyPrefix).HasMaxLength(64);

        builder.HasIndex(t => t.TenantId);

        builder.HasOne(t => t.ApiKey)
            .WithMany()
            .HasForeignKey(t => t.ApiKeyId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
