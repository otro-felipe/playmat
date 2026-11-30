package mage.cards.g;

import mage.MageInt;
import mage.abilities.Ability;
import mage.abilities.common.EntersBattlefieldTriggeredAbility;
import mage.abilities.common.SimpleActivatedAbility;
import mage.abilities.common.SimpleStaticAbility;
import mage.abilities.costs.mana.GenericManaCost;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.CopyEffect;
import mage.abilities.effects.common.continuous.BoostEquippedEffect;
import mage.abilities.keyword.EquipAbility;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.constants.SuperType;
import mage.filter.common.FilterControlledPermanent;
import mage.filter.predicate.permanent.TokenPredicate;
import mage.game.Game;
import mage.game.permanent.Permanent;
import mage.game.permanent.token.TokenImpl;
import mage.target.TargetPermanent;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class GwyndalaTheProgeny extends CardImpl {

    private static final FilterControlledPermanent filter = new FilterControlledPermanent(SubType.EQUIPMENT, "Equipment you control");

    public GwyndalaTheProgeny(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.CREATURE}, "{1}{U}");

        this.supertype.add(SuperType.LEGENDARY);
        this.subtype.add(SubType.VAU_NAKAT);
        this.subtype.add(SubType.ADVISOR);
        this.power = new MageInt(1);
        this.toughness = new MageInt(1);

        // When Gwyndala enters, create a colorless Equipment artifact token named Neuroflux Heirloom with "Equipped creature gets +1/+1" and equip {2}. Attach it to Gwyndala.
        this.addAbility(new EntersBattlefieldTriggeredAbility(new GwyndalaTheProgenyTokenEffect()));

        // {2}: Each Equipment token you control becomes a copy of target Equipment you control until end of turn.
        Ability ability = new SimpleActivatedAbility(new GwyndalaTheProgenyCopyEffect(), new GenericManaCost(2));
        ability.addTarget(new TargetPermanent(filter));
        this.addAbility(ability);
    }

    private GwyndalaTheProgeny(final GwyndalaTheProgeny card) {
        super(card);
    }

    @Override
    public GwyndalaTheProgeny copy() {
        return new GwyndalaTheProgeny(this);
    }
}

class GwyndalaTheProgenyTokenEffect extends OneShotEffect {

    GwyndalaTheProgenyTokenEffect() {
        super(Outcome.BoostCreature);
        staticText = "create a colorless Equipment artifact token named Neuroflux Heirloom with "
                + "\"Equipped creature gets +1/+1\" and equip {2}. Attach it to {this}";
    }

    private GwyndalaTheProgenyTokenEffect(final GwyndalaTheProgenyTokenEffect effect) {
        super(effect);
    }

    @Override
    public GwyndalaTheProgenyTokenEffect copy() {
        return new GwyndalaTheProgenyTokenEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        NeurofluxHeirloomToken token = new NeurofluxHeirloomToken();
        token.putOntoBattlefield(1, game, source, source.getControllerId());
        Permanent gwyndala = source.getSourcePermanentIfItStillExists(game);
        if (gwyndala == null) {
            return true;
        }
        for (UUID tokenId : token.getLastAddedTokenIds()) {
            gwyndala.addAttachment(tokenId, source, game);
        }
        return true;
    }
}

class GwyndalaTheProgenyCopyEffect extends OneShotEffect {

    private static final FilterControlledPermanent equipmentTokens = new FilterControlledPermanent(SubType.EQUIPMENT);

    static {
        equipmentTokens.add(TokenPredicate.TRUE);
    }

    GwyndalaTheProgenyCopyEffect() {
        super(Outcome.Copy);
        staticText = "each Equipment token you control becomes a copy of target Equipment you control until end of turn";
    }

    private GwyndalaTheProgenyCopyEffect(final GwyndalaTheProgenyCopyEffect effect) {
        super(effect);
    }

    @Override
    public GwyndalaTheProgenyCopyEffect copy() {
        return new GwyndalaTheProgenyCopyEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Permanent copyFrom = game.getPermanent(getTargetPointer().getFirst(game, source));
        if (copyFrom == null) {
            return false;
        }
        for (Permanent token : game.getBattlefield().getActivePermanents(equipmentTokens, source.getControllerId(), source, game)) {
            if (!token.getId().equals(copyFrom.getId())) {
                game.addEffect(new CopyEffect(Duration.EndOfTurn, copyFrom.copy(), token.getId()), source);
            }
        }
        return true;
    }
}

class NeurofluxHeirloomToken extends TokenImpl {

    NeurofluxHeirloomToken() {
        super("Neuroflux Heirloom", "colorless Equipment artifact token named Neuroflux Heirloom with \"Equipped creature gets +1/+1\" and equip {2}");
        cardType.add(CardType.ARTIFACT);
        subtype.add(SubType.EQUIPMENT);
        this.addAbility(new SimpleStaticAbility(new BoostEquippedEffect(1, 1)));
        this.addAbility(new EquipAbility(2));
    }

    private NeurofluxHeirloomToken(final NeurofluxHeirloomToken token) {
        super(token);
    }

    @Override
    public NeurofluxHeirloomToken copy() {
        return new NeurofluxHeirloomToken(this);
    }
}
